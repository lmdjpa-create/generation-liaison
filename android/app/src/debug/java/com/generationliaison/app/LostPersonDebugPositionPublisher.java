package com.generationliaison.app;

import java.io.IOException;
import java.security.GeneralSecurityException;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.LongSupplier;
import org.json.JSONException;

final class LostPersonDebugPositionPublisher {
    interface Transport {
        String activeEventId(Guard guard) throws IOException, GeneralSecurityException, JSONException;
        String sendPosition(String eventId, double latitude, double longitude, double accuracy, String capturedAt, Guard guard)
            throws IOException, GeneralSecurityException, JSONException;
    }

    interface Guard {
        void check() throws IOException;
    }

    enum Outcome { NO_ACTIVE_SEARCH, POSITION_RECORDED }

    static final class StaleFixException extends IOException {
        StaleFixException() { super("Position unavailable or no longer recent"); }
    }

    static final class CancelledException extends IOException {
        CancelledException() { super("Position request cancelled"); }
    }

    private final Transport transport;
    private final LongSupplier realtimeNs;
    private final Guard availability;
    private final AtomicBoolean cancelled = new AtomicBoolean();

    LostPersonDebugPositionPublisher(Transport transport, LongSupplier realtimeNs) {
        this(transport, realtimeNs, () -> {});
    }

    LostPersonDebugPositionPublisher(Transport transport, LongSupplier realtimeNs, Guard availability) {
        if (transport == null || realtimeNs == null || availability == null) throw new IllegalArgumentException("Missing publisher dependency");
        this.transport = transport;
        this.realtimeNs = realtimeNs;
        this.availability = availability;
    }

    void cancel() {
        cancelled.set(true);
    }

    Outcome publish(LostPersonFixBuffer.Fix fix) throws IOException, GeneralSecurityException, JSONException {
        check(fix);
        String eventId = transport.activeEventId(() -> check(fix));
        check(fix);
        if (eventId == null) return Outcome.NO_ACTIVE_SEARCH;
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        transport.sendPosition(eventId, fix.latitude, fix.longitude, fix.accuracy,
            format.format(new Date(fix.timestamp)), () -> check(fix));
        return Outcome.POSITION_RECORDED;
    }

    private void check(LostPersonFixBuffer.Fix fix) throws IOException {
        if (cancelled.get()) throw new CancelledException();
        if (fix == null || !fix.usable(realtimeNs.getAsLong())) throw new StaleFixException();
        availability.check();
        if (cancelled.get()) throw new CancelledException();
        if (!fix.usable(realtimeNs.getAsLong())) throw new StaleFixException();
    }
}
