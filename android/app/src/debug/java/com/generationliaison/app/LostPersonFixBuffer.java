package com.generationliaison.app;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

final class LostPersonFixBuffer {
    private static final int MAX_FIXES = 128;
    private final List<Fix> fixes = new ArrayList<>();

    static final class Fix {
        final double latitude;
        final double longitude;
        final float accuracy;
        final long timestamp;
        final long realtimeNs;

        Fix(double latitude, double longitude, float accuracy, long timestamp, long realtimeNs) {
            this.latitude = latitude;
            this.longitude = longitude;
            this.accuracy = accuracy;
            this.timestamp = timestamp;
            this.realtimeNs = realtimeNs;
        }

        boolean usable(long nowRealtimeNs) {
            return LostPersonFixPolicy.usable(latitude, longitude, accuracy, timestamp, realtimeNs, nowRealtimeNs);
        }
    }

    void add(Fix fix, long nowRealtimeNs) {
        prune(nowRealtimeNs);
        if (!fix.usable(nowRealtimeNs)) return;
        fixes.add(fix);
        if (fixes.size() > MAX_FIXES) {
            int oldest = 0;
            for (int i = 1; i < fixes.size(); i++) {
                if (fixes.get(i).realtimeNs < fixes.get(oldest).realtimeNs) oldest = i;
            }
            fixes.remove(oldest);
        }
    }

    Fix best(long nowRealtimeNs) {
        prune(nowRealtimeNs);
        Fix best = null;
        for (Fix fix : fixes) {
            if (best == null || LostPersonFixPolicy.better(fix.accuracy, fix.realtimeNs,
                    best.accuracy, best.realtimeNs, nowRealtimeNs)) best = fix;
        }
        return best;
    }

    void clear() {
        fixes.clear();
    }

    private void prune(long nowRealtimeNs) {
        Iterator<Fix> iterator = fixes.iterator();
        while (iterator.hasNext()) {
            if (!iterator.next().usable(nowRealtimeNs)) iterator.remove();
        }
    }
}
