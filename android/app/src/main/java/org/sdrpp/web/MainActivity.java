package org.sdrpp.web;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RtlUsbBridgePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
