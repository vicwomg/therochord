package com.vicwomg.therochord;

import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(TherochordMotionPlugin.class);
        super.onCreate(savedInstanceState);

        WebView webView = getBridge().getWebView();
        if (webView != null) {
            WebSettings settings = webView.getSettings();
            // Allow Web Audio / media playback without requiring an initial button tap
            settings.setMediaPlaybackRequiresUserGesture(false);
            webView.setBackgroundColor(Color.parseColor("#121212"));
        }
    }
}
