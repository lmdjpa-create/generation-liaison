package com.generationliaison.app;

final class LostPersonFixPolicy {
    private static final long MAX_FIX_AGE_NS = 10000000000L;

    static boolean usable(double latitude, double longitude, float accuracy, long timestamp,
                          long fixRealtimeNs, long nowRealtimeNs) {
        return Double.isFinite(latitude) && latitude >= -90 && latitude <= 90
            && Double.isFinite(longitude) && longitude >= -180 && longitude <= 180
            && Float.isFinite(accuracy) && accuracy >= 0 && timestamp > 0
            && fresh(fixRealtimeNs, nowRealtimeNs);
    }

    static boolean fresh(long fixRealtimeNs, long nowRealtimeNs) {
        return fixRealtimeNs > 0 && nowRealtimeNs >= fixRealtimeNs
            && nowRealtimeNs - fixRealtimeNs <= MAX_FIX_AGE_NS;
    }

    static boolean better(float accuracy, long realtimeNs, float previousAccuracy, long previousRealtimeNs,
                          long nowRealtimeNs) {
        return !fresh(previousRealtimeNs, nowRealtimeNs) || accuracy < previousAccuracy
            || (accuracy == previousAccuracy && realtimeNs > previousRealtimeNs);
    }

    private LostPersonFixPolicy() {}
}
