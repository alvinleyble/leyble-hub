package com.leyble.hub;

import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.MediaStore;

import androidx.activity.result.ActivityResult;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Photos of a truckload's papers, and reading them on the device.
 *
 * Google ML Kit text recognition with the Latin model built into the app
 * (com.google.mlkit:text-recognition), so it reads with no connection from the first
 * launch. Nothing from a photo or its text is sent anywhere by this code.
 *
 *   takePhoto()          the camera, through the system camera app; the photo is written
 *                        straight into this app's own storage
 *   pickPhotos()         photos already on the device, several at once; each is copied
 *                        byte for byte into this app's own storage
 *   savePhoto({ data })  a photo downloaded from the Hub's server ("To enter"), as
 *                        base64, written byte for byte into this app's own storage
 *   read({ path })       read one photo at the size it was taken (never shrunk); if the
 *                        lines lie sideways or upside-down, turn it and read again
 *   removePhoto({ path })
 *
 * Photos live in files/photos/ (app-private, kept across app updates), each with a small
 * copy in files/photos/thumbs/ for lists. The JavaScript side is
 * client/src/pages/incoming/photo/textReader.js.
 */
@CapacitorPlugin(name = "TextReader")
public class TextReaderPlugin extends Plugin {

    private static final int THUMB_LONG_SIDE = 480;
    private static final int MAX_PICK = 20;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private TextRecognizer recognizer;
    private String pendingCameraPath;

    private TextRecognizer recognizer() {
        if (recognizer == null) recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
        return recognizer;
    }

    private File photosDir() {
        File d = new File(getContext().getFilesDir(), "photos");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    private File thumbsDir() {
        File d = new File(photosDir(), "thumbs");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    // ── Taking a photo ───────────────────────────────────────────────────────

    @PluginMethod
    public void takePhoto(PluginCall call) {
        Context ctx = getContext();
        String id = UUID.randomUUID().toString();
        File file = new File(photosDir(), id + ".jpg");
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
        Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        intent.putExtra(MediaStore.EXTRA_OUTPUT, uri);
        intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        pendingCameraPath = file.getAbsolutePath();
        try {
            startActivityForResult(call, intent, "onCamera");
        } catch (Exception e) {
            pendingCameraPath = null;
            call.reject("No camera app is available on this device.", "no-camera");
        }
    }

    @ActivityCallback
    private void onCamera(PluginCall call, ActivityResult result) {
        if (call == null) return;
        final String path = pendingCameraPath;
        pendingCameraPath = null;
        if (path == null) { call.reject("The photo was lost.", "lost"); return; }
        final File file = new File(path);
        if (result.getResultCode() != Activity.RESULT_OK || !file.exists() || file.length() == 0) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            JSObject out = new JSObject();
            out.put("cancelled", true);
            call.resolve(out);
            return;
        }
        worker.execute(() -> {
            try {
                JSObject out = new JSObject();
                out.put("photo", describe(file));
                call.resolve(out);
            } catch (Exception e) {
                call.reject("The photo could not be saved.", "save-failed", e);
            }
        });
    }

    // ── Choosing photos already on the device ────────────────────────────────

    @PluginMethod
    public void pickPhotos(PluginCall call) {
        // The system photo picker (no permission needed); on devices without it, androidx
        // falls back to the ordinary "choose a file" screen.
        Intent intent = new ActivityResultContracts.PickMultipleVisualMedia(MAX_PICK).createIntent(
            getContext(),
            new PickVisualMediaRequest.Builder()
                .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE)
                .build());
        try {
            startActivityForResult(call, intent, "onPicked");
        } catch (Exception e) {
            call.reject("Photos cannot be chosen on this device.", "no-picker");
        }
    }

    @ActivityCallback
    private void onPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        final List<Uri> uris = new ArrayList<>();
        if (result.getResultCode() == Activity.RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) uris.add(clip.getItemAt(i).getUri());
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
        }
        worker.execute(() -> {
            JSArray photos = new JSArray();
            for (Uri uri : uris) {
                File file = new File(photosDir(), UUID.randomUUID().toString() + ".jpg");
                try (InputStream in = getContext().getContentResolver().openInputStream(uri);
                     OutputStream outStream = new FileOutputStream(file)) {
                    if (in == null) continue;
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) outStream.write(buf, 0, n);
                } catch (IOException e) {
                    //noinspection ResultOfMethodCallIgnored
                    file.delete();
                    continue;
                }
                try {
                    photos.put(describe(file));
                } catch (Exception e) {
                    //noinspection ResultOfMethodCallIgnored
                    file.delete();
                }
            }
            JSObject out = new JSObject();
            out.put("photos", photos);
            call.resolve(out);
        });
    }

    // ── A photo from the server ──────────────────────────────────────────────

    @PluginMethod
    public void savePhoto(PluginCall call) {
        final String data = call.getString("data");
        if (data == null || data.isEmpty()) { call.reject("No photo was given.", "no-data"); return; }
        worker.execute(() -> {
            File file = new File(photosDir(), UUID.randomUUID().toString() + ".jpg");
            try (OutputStream out = new FileOutputStream(file)) {
                out.write(android.util.Base64.decode(data, android.util.Base64.DEFAULT));
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
                call.reject("The photo could not be saved.", "save-failed", e);
                return;
            }
            try {
                JSObject out = new JSObject();
                out.put("photo", describe(file));
                call.resolve(out);
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
                call.reject("This is not a photo.", "not-photo", e);
            }
        });
    }

    // ── Reading ──────────────────────────────────────────────────────────────

    @PluginMethod
    public void read(PluginCall call) {
        final String path = call.getString("path");
        if (path == null || !inPhotos(new File(path))) { call.reject("Not a photo of this app.", "bad-path"); return; }
        worker.execute(() -> {
            Bitmap bmp = null;
            try {
                long t0 = SystemClock.elapsedRealtime();
                bmp = BitmapFactory.decodeFile(path);
                if (bmp == null) { call.reject("The photo could not be opened.", "decode-failed"); return; }
                int exif = exifDegrees(path);
                if (exif != 0) bmp = rotate(bmp, exif);
                Text text = Tasks.await(recognizer().process(InputImage.fromBitmap(bmp, 0)));
                int turn = 0;
                float angle = medianAngle(text);
                // The lines lie sideways or upside-down: turn the page upright and read again.
                if (Math.abs(angle) > 30) {
                    int snapped = Math.round(angle / 90f) * 90;
                    turn = ((-snapped % 360) + 360) % 360;
                    if (turn != 0) {
                        bmp = rotate(bmp, turn);
                        text = Tasks.await(recognizer().process(InputImage.fromBitmap(bmp, 0)));
                    }
                }
                // The small copy for lists, the right way up now that the turn is known.
                // The photo itself is never changed.
                if (turn != 0) writeThumb(bmp, new File(thumbsDir(), new File(path).getName()));
                JSObject out = new JSObject();
                out.put("w", bmp.getWidth());
                out.put("h", bmp.getHeight());
                out.put("turn", turn);
                out.put("ms", SystemClock.elapsedRealtime() - t0);
                out.put("lines", lines(text));
                call.resolve(out);
            } catch (OutOfMemoryError e) {
                call.reject("The photo is too large to read on this device.", "too-large");
            } catch (Exception e) {
                call.reject("The photo could not be read.", "read-failed", e);
            } finally {
                if (bmp != null) bmp.recycle();
            }
        });
    }

    @PluginMethod
    public void removePhoto(PluginCall call) {
        String path = call.getString("path");
        if (path != null) {
            File f = new File(path);
            if (inPhotos(f)) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
                //noinspection ResultOfMethodCallIgnored
                new File(thumbsDir(), f.getName()).delete();
            }
        }
        call.resolve();
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    private boolean inPhotos(File f) {
        try {
            return f.getCanonicalPath().startsWith(photosDir().getCanonicalPath() + File.separator);
        } catch (IOException e) {
            return false;
        }
    }

    /** A saved photo's size (the right way up, as its EXIF says) and a small copy for lists. */
    private JSObject describe(File file) throws IOException {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IOException("not an image");
        int exif = exifDegrees(file.getAbsolutePath());
        int w = bounds.outWidth, h = bounds.outHeight;
        if (exif == 90 || exif == 270) { int t = w; w = h; h = t; }

        File thumb = new File(thumbsDir(), file.getName());
        BitmapFactory.Options small = new BitmapFactory.Options();
        int sample = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= THUMB_LONG_SIDE) sample *= 2;
        small.inSampleSize = sample;
        Bitmap t = BitmapFactory.decodeFile(file.getAbsolutePath(), small);
        if (t != null) {
            if (exif != 0) t = rotate(t, exif);
            try (OutputStream out = new FileOutputStream(thumb)) {
                t.compress(Bitmap.CompressFormat.JPEG, 80, out);
            }
            t.recycle();
        }

        String id = file.getName().replaceAll("\\.jpg$", "");
        JSObject o = new JSObject();
        o.put("id", id);
        o.put("path", file.getAbsolutePath());
        o.put("url", Uri.fromFile(file).toString());
        o.put("thumbUrl", Uri.fromFile(thumb).toString());
        o.put("w", w);
        o.put("h", h);
        return o;
    }

    private static void writeThumb(Bitmap upright, File thumb) {
        float k = (float) THUMB_LONG_SIDE / Math.max(upright.getWidth(), upright.getHeight());
        Bitmap t = Bitmap.createScaledBitmap(upright, Math.max(1, Math.round(upright.getWidth() * k)),
            Math.max(1, Math.round(upright.getHeight() * k)), true);
        try (OutputStream out = new FileOutputStream(thumb)) {
            t.compress(Bitmap.CompressFormat.JPEG, 80, out);
        } catch (IOException ignored) {
            // The list keeps the earlier small copy.
        }
        if (t != upright) t.recycle();
    }

    private static int exifDegrees(String path) {
        try {
            int o = new ExifInterface(path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            if (o == ExifInterface.ORIENTATION_ROTATE_90) return 90;
            if (o == ExifInterface.ORIENTATION_ROTATE_180) return 180;
            if (o == ExifInterface.ORIENTATION_ROTATE_270) return 270;
        } catch (IOException ignored) {
            // No EXIF: take it as it is.
        }
        return 0;
    }

    private static Bitmap rotate(Bitmap src, int degrees) {
        Matrix m = new Matrix();
        m.postRotate(degrees);
        Bitmap r = Bitmap.createBitmap(src, 0, 0, src.getWidth(), src.getHeight(), m, true);
        if (r != src) src.recycle();
        return r;
    }

    private static float medianAngle(Text text) {
        List<Float> a = new ArrayList<>();
        for (Text.TextBlock b : text.getTextBlocks()) for (Text.Line l : b.getLines()) a.add(l.getAngle());
        if (a.isEmpty()) return 0;
        Collections.sort(a);
        return a.get(a.size() / 2);
    }

    private static JSArray box(Rect r) {
        JSArray a = new JSArray();
        if (r == null) return a;
        a.put(r.left); a.put(r.top); a.put(r.right); a.put(r.bottom);
        return a;
    }

    private static JSArray lines(Text text) {
        JSArray lines = new JSArray();
        for (Text.TextBlock b : text.getTextBlocks()) {
            for (Text.Line l : b.getLines()) {
                JSObject lo = new JSObject();
                lo.put("text", l.getText());
                lo.put("box", box(l.getBoundingBox()));
                lo.put("angle", (double) l.getAngle());
                JSArray els = new JSArray();
                for (Text.Element e : l.getElements()) {
                    JSObject eo = new JSObject();
                    eo.put("text", e.getText());
                    eo.put("box", box(e.getBoundingBox()));
                    els.put(eo);
                }
                lo.put("elements", els);
                lines.put(lo);
            }
        }
        return lines;
    }
}
