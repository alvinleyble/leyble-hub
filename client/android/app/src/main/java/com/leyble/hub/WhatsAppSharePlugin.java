package com.leyble.hub;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;

/**
 * The Report button on an SIV that differs from the AR (client/src/pages/incoming/
 * whatsAppShare.js): Android's own share, handed straight to the WhatsApp app with the
 * message and the SIV's photos. The person picks the group and taps send; nothing is
 * sent from here, and there is no bot, no WhatsApp API and no number of our own.
 *
 *   share({ text, files: [{ path } | { data, mime }] })
 *     path   a photo this device took, in files/photos/ (TextReaderPlugin.java)
 *     data   a photo's bytes, base64, fetched from the server; written to
 *            cache/whatsapp-report/ for the share, and replaced at the next share
 *   → resolves once WhatsApp is opened; rejects with code "not_installed" when neither
 *     WhatsApp nor WhatsApp Business is on the device.
 *
 * With one photo or none it is ACTION_SEND; with several, ACTION_SEND_MULTIPLE. Either
 * way the text goes as EXTRA_TEXT, which WhatsApp shows as the caption of the (first)
 * photo. The text is also put on the clipboard, so should a WhatsApp version leave it
 * off a several-photo share, it can still be pasted into the chat.
 */
@CapacitorPlugin(name = "WhatsAppShare")
public class WhatsAppSharePlugin extends Plugin {

    // WhatsApp first; WhatsApp Business when that is the one on the device.
    private static final String[] PACKAGES = { "com.whatsapp", "com.whatsapp.w4b" };

    private String installedWhatsApp() {
        PackageManager pm = getContext().getPackageManager();
        for (String p : PACKAGES) {
            try {
                pm.getPackageInfo(p, 0);
                return p;
            } catch (PackageManager.NameNotFoundException ignored) {
                // try the next one
            }
        }
        return null;
    }

    private File shareDir() {
        File d = new File(getContext().getCacheDir(), "whatsapp-report");
        File[] old = d.listFiles();
        if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
            f.delete();
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    /** A photo this device took: only from its own photos folder, never any other file. */
    private File heldPhoto(String path) throws IOException {
        File photos = new File(getContext().getFilesDir(), "photos").getCanonicalFile();
        File f = new File(path).getCanonicalFile();
        if (!f.getPath().startsWith(photos.getPath() + File.separator) || !f.isFile()) return null;
        return f;
    }

    private static String extensionFor(String mime) {
        if (mime == null) return ".jpg";
        if (mime.contains("png")) return ".png";
        if (mime.contains("webp")) return ".webp";
        return ".jpg";
    }

    @PluginMethod
    public void share(PluginCall call) {
        Context ctx = getContext();
        String app = installedWhatsApp();
        if (app == null) {
            call.reject("WhatsApp is not on this device.", "not_installed");
            return;
        }
        String text = call.getString("text", "");
        JSArray files = call.getArray("files", new JSArray());
        ArrayList<Uri> uris = new ArrayList<>();
        File dir = null;
        for (int i = 0; i < files.length(); i++) {
            try {
                JSONObject f = files.getJSONObject(i);
                File file = null;
                if (f.has("path")) {
                    file = heldPhoto(f.getString("path"));
                } else if (f.has("data")) {
                    if (dir == null) dir = shareDir();
                    file = new File(dir, "siv-page-" + (i + 1) + extensionFor(f.optString("mime")));
                    try (FileOutputStream out = new FileOutputStream(file)) {
                        out.write(Base64.decode(f.getString("data"), Base64.DEFAULT));
                    }
                }
                if (file != null) uris.add(FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file));
            } catch (Exception e) {
                // A photo that cannot be had is left out; the message and the others still go.
            }
        }

        Intent intent;
        if (uris.size() > 1) {
            intent = new Intent(Intent.ACTION_SEND_MULTIPLE);
            intent.setType("image/*");
            intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
        } else if (uris.size() == 1) {
            intent = new Intent(Intent.ACTION_SEND);
            intent.setType("image/*");
            intent.putExtra(Intent.EXTRA_STREAM, uris.get(0));
        } else {
            intent = new Intent(Intent.ACTION_SEND);
            intent.setType("text/plain");
        }
        intent.putExtra(Intent.EXTRA_TEXT, text);
        if (!uris.isEmpty()) {
            ClipData clip = ClipData.newRawUri("SIV", uris.get(0));
            for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
            intent.setClipData(clip);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        }
        intent.setPackage(app);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

        try {
            ClipboardManager cb = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cb != null) cb.setPrimaryClip(ClipData.newPlainText("Report", text));
        } catch (Exception ignored) {
            // the clipboard is only a spare copy
        }

        try {
            getActivity().startActivity(intent);
        } catch (Exception e) {
            call.reject("WhatsApp could not be opened.", "failed");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("app", app);
        ret.put("photos", uris.size());
        call.resolve(ret);
    }
}
