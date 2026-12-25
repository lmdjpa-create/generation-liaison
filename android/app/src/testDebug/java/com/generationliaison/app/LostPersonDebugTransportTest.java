package com.generationliaison.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class LostPersonDebugTransportTest {
    @Test
    public void acceptsOnlyHttpsOrigins() {
        assertEquals("https://example.test", LostPersonDebugTransport.apiOrigin("https://example.test").toString());
        for (String invalid : new String[]{
                "http://example.test", "https://user@example.test", "https://example.test/path",
                "https://example.test?token=x", "https://example.test/#fragment", "//example.test" }) {
            try {
                LostPersonDebugTransport.apiOrigin(invalid);
                fail("Accepted invalid API origin: " + invalid);
            } catch (IllegalArgumentException expected) {
                // Expected.
            }
        }
    }

    @Test
    public void acceptsOnlyCanonicalEventIdentifiers() {
        assertTrue(LostPersonDebugTransport.validEventId("90a30e2e-6a5a-4401-8c77-f640e40356bf"));
        assertFalse(LostPersonDebugTransport.validEventId("1-1-1-1-1"));
        assertFalse(LostPersonDebugTransport.validEventId("../other"));
    }

    @Test
    public void rejectsInvalidPositionsBeforeSending() {
        String time = "2026-01-01T10:00:00.000Z";
        assertTrue(LostPersonDebugTransport.validPosition(90, -180, 0, time));
        assertFalse(LostPersonDebugTransport.validPosition(Double.NaN, 0, 1, time));
        assertFalse(LostPersonDebugTransport.validPosition(91, 0, 1, time));
        assertFalse(LostPersonDebugTransport.validPosition(0, -181, 1, time));
        assertFalse(LostPersonDebugTransport.validPosition(0, 0, -1, time));
        assertFalse(LostPersonDebugTransport.validPosition(0, 0, 1, "2026-01-01T10:00:00Z"));
    }

    @Test
    public void transportIsNotACapacitorPlugin() {
        assertFalse(com.getcapacitor.Plugin.class.isAssignableFrom(LostPersonDebugTransport.class));
    }
}
