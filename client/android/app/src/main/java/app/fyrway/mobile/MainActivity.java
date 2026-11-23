package app.fyrway.mobile;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local (app-module) plugins must be registered before super.onCreate.
        registerPlugin(FyrwaySecureStoragePlugin.class);
        registerPlugin(FyrwayContactsPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
