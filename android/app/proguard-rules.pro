# Keep the JavaScript bridge methods callable from the WebView.
-keepclassmembers class tv.lumen.app.NativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface

# Public entry points exercised by instrumentation against the minified APK.
-keep class tv.lumen.app.MainActivity { public *; protected void onActivityResult(int, int, android.content.Intent); }

