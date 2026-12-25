package com.generationliaison.app;

import com.getcapacitor.BridgeActivity;

final class LostPersonBuildPlugins {
    static void register(BridgeActivity activity) {
        activity.registerPlugin(LostPersonGrantRecoveryPlugin.class);
    }

    private LostPersonBuildPlugins() {}
}
