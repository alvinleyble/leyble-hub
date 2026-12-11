package com.leyble.hub;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

import org.junit.Test;

/**
 * Nothing about the PartnerKonnect login appears in any log: the classes that hold it
 * never write to the log, print, or dump a stack trace, and the page's own console is
 * swallowed rather than copied to the phone's log. (The on-device test also searches the
 * phone's log for the invented password after signing in with it.)
 */
public class LoginNeverLoggedTest {

    private static String source(String name) throws IOException {
        Path p = Paths.get("src/main/java/com/leyble/hub/" + name);
        return new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
    }

    @Test
    public void theLoginsClassesNeverLog() throws IOException {
        for (String name : new String[] { "PartnerKonnectPlugin.java", "LoginVault.java", "SignInFlow.java", "PortalSite.java" }) {
            String s = source(name);
            assertFalse(name + " uses android.util.Log", s.contains("android.util.Log") || s.matches("(?s).*\\bLog\\.[a-z]+\\(.*"));
            assertFalse(name + " uses Capacitor's Logger", s.contains("Logger."));
            assertFalse(name + " prints", s.contains("System.out") || s.contains("System.err"));
            assertFalse(name + " dumps a stack trace", s.contains("printStackTrace"));
        }
    }

    @Test
    public void thePagesConsoleIsSwallowed() throws IOException {
        String s = source("PartnerKonnectPlugin.java");
        assertTrue(s.matches("(?s).*onConsoleMessage\\(ConsoleMessage consoleMessage\\)\\s*\\{\\s*return true;.*"));
        assertTrue("every WebView of the screen gets it", s.contains("portal.setWebChromeClient(new QuietChrome())"));
    }

    @Test
    public void theLoginNeverReachesTheJavaScriptSide() throws IOException {
        String s = source("PartnerKonnectPlugin.java");
        // Everything sent to the app's JavaScript is a JSObject; these are all its keys.
        java.util.Set<String> allowed = new java.util.HashSet<>(java.util.Arrays.asList(
            "saved", "secure", "testSite", "kind", "result", "replacing", "json"));
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("\\.put\\(\"([A-Za-z]+)\"").matcher(s);
        int puts = 0;
        while (m.find()) {
            puts++;
            assertTrue("sends \"" + m.group(1) + "\" to JavaScript", allowed.contains(m.group(1)));
        }
        assertTrue(puts > 0);
        assertFalse("no JavaScript bridge the page could call", s.contains("addJavascriptInterface"));
    }
}
