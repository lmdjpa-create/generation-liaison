package com.generationliaison.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "LostPersonGrantRecovery")
public class LostPersonGrantRecoveryPlugin extends Plugin {
    @PluginMethod
    public void reconcilePending(PluginCall call) {
        JSObject result = new JSObject();
        result.put("reconciled", false);
        call.resolve(result);
    }

    @PluginMethod
    public void clearPendingAfterSessionRevocation(PluginCall call) {
        JSObject result = new JSObject();
        result.put("cleared", false);
        call.resolve(result);
    }

    @PluginMethod
    public void prepareSessionRevocation(PluginCall call) {
        JSObject result = new JSObject();
        result.put("prepared", false);
        call.resolve(result);
    }

    @PluginMethod
    public void abortSessionRevocation(PluginCall call) {
        call.resolve();
    }
}
