package com.generationliaison.app;

import java.io.IOException;
import org.junit.Test;
import static org.junit.Assert.*;

public class LostPersonDebugPositionPublisherTest {
    private static final String EVENT = "90a30e2e-6a5a-4401-8c77-f640e40356bf";
    private static final long SECOND = 1000000000L;

    private static class FakeTransport implements LostPersonDebugPositionPublisher.Transport {
        String active = EVENT;
        boolean sent;
        boolean checked;
        String capturedAt;
        Runnable beforeResponse = () -> {};
        Runnable beforeSearch = () -> {};
        Runnable beforeSend = () -> {};
        IOException error;

        @Override public String activeEventId(LostPersonDebugPositionPublisher.Guard guard) throws IOException {
            beforeSearch.run();
            guard.check();
            checked = true;
            beforeResponse.run();
            if (error != null) throw error;
            return active;
        }

        @Override public String sendPosition(String eventId, double latitude, double longitude, double accuracy,
                                             String time, LostPersonDebugPositionPublisher.Guard guard) throws IOException {
            beforeSend.run();
            guard.check();
            assertEquals(EVENT, eventId);
            assertEquals(0, latitude, 0);
            assertEquals(0, longitude, 0);
            assertEquals(12, accuracy, 0);
            sent = true;
            capturedAt = time;
            return EVENT;
        }
    }

    @Test
    public void sendsRecentFixOnlyForAnActiveSearch() throws Exception {
        FakeTransport transport = new FakeTransport();
        LostPersonDebugPositionPublisher publisher = new LostPersonDebugPositionPublisher(transport, () -> 2 * SECOND);
        LostPersonFixBuffer.Fix fix = new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L, SECOND);
        transport.active = null;
        assertEquals(LostPersonDebugPositionPublisher.Outcome.NO_ACTIVE_SEARCH, publisher.publish(fix));
        assertFalse(transport.sent);
        transport.active = EVENT;
        assertEquals(LostPersonDebugPositionPublisher.Outcome.POSITION_RECORDED, publisher.publish(fix));
        assertTrue(transport.sent);
        assertEquals("2026-01-01T10:00:00.000Z", transport.capturedAt);
    }

    @Test
    public void doesNotSendIfFixExpiresDuringSearchCheck() throws Exception {
        long[] now = { 2 * SECOND };
        FakeTransport transport = new FakeTransport();
        transport.beforeResponse = () -> now[0] = 12 * SECOND;
        LostPersonDebugPositionPublisher publisher = new LostPersonDebugPositionPublisher(transport, () -> now[0]);
        try {
            publisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L, SECOND));
            fail("An expired fix must not be sent.");
        } catch (LostPersonDebugPositionPublisher.StaleFixException expected) {
            assertFalse(transport.sent);
        }
    }

    @Test
    public void rejectsAnAlreadyStaleFixBeforeAnyRequest() throws Exception {
        FakeTransport transport = new FakeTransport();
        LostPersonDebugPositionPublisher publisher = new LostPersonDebugPositionPublisher(transport, () -> 12 * SECOND);
        try {
            publisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L, SECOND));
            fail("An expired fix must not start a search request.");
        } catch (LostPersonDebugPositionPublisher.StaleFixException expected) {
            assertFalse(transport.checked);
            assertFalse(transport.sent);
        }
    }

    @Test
    public void propagatesSearchFailureWithoutSending() throws Exception {
        FakeTransport transport = new FakeTransport();
        transport.error = new IOException("test failure");
        LostPersonDebugPositionPublisher publisher = new LostPersonDebugPositionPublisher(transport, () -> 2 * SECOND);
        try {
            publisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L, SECOND));
            fail("A failed search must not be treated as inactive.");
        } catch (IOException expected) {
            assertSame(transport.error, expected);
            assertFalse(transport.sent);
        }
    }

    @Test
    public void cancellationDuringSearchPreventsPositionSend() throws Exception {
        FakeTransport transport = new FakeTransport();
        LostPersonDebugPositionPublisher publisher = new LostPersonDebugPositionPublisher(transport, () -> 2 * SECOND);
        transport.beforeResponse = publisher::cancel;
        try {
            publisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L, SECOND));
            fail("Cancellation must stop the position request.");
        } catch (LostPersonDebugPositionPublisher.CancelledException expected) {
            assertTrue(transport.checked);
            assertFalse(transport.sent);
        }
    }

    @Test
    public void cancellationOrExpiryWhileWaitingToSearchPreventsRequest() throws Exception {
        for (boolean cancel : new boolean[] { true, false }) {
            long[] now = { 2 * SECOND };
            FakeTransport transport = new FakeTransport();
            LostPersonDebugPositionPublisher publisher = new LostPersonDebugPositionPublisher(transport, () -> now[0]);
            transport.beforeSearch = () -> {
                if (cancel) publisher.cancel();
                else now[0] = 12 * SECOND;
            };
            try {
                publisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L, SECOND));
                fail("A cancelled or expired fix must not start a search request.");
            } catch (LostPersonDebugPositionPublisher.CancelledException | LostPersonDebugPositionPublisher.StaleFixException expected) {
                assertFalse(transport.checked);
                assertFalse(transport.sent);
            }
        }
    }

    @Test
    public void cancellationOrExpiryWhileWaitingToSendPreventsPositionSend() throws Exception {
        for (boolean cancel : new boolean[] { true, false }) {
            long[] now = { 2 * SECOND };
            FakeTransport transport = new FakeTransport();
            LostPersonDebugPositionPublisher publisher = new LostPersonDebugPositionPublisher(transport, () -> now[0]);
            transport.beforeSend = () -> {
                if (cancel) publisher.cancel();
                else now[0] = 12 * SECOND;
            };
            try {
                publisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L, SECOND));
                fail("A cancelled or expired fix must not be sent.");
            } catch (LostPersonDebugPositionPublisher.CancelledException | LostPersonDebugPositionPublisher.StaleFixException expected) {
                assertFalse(transport.sent);
            }
        }
    }

    @Test
    public void availabilityLossDuringSearchPreventsPositionSend() throws Exception {
        FakeTransport transport = new FakeTransport();
        boolean[] available = { true };
        LostPersonDebugPositionPublisher publisher = new LostPersonDebugPositionPublisher(transport, () -> 2 * SECOND, () -> {
            if (!available[0]) throw new IOException("Location or notification unavailable");
        });
        transport.beforeResponse = () -> available[0] = false;
        try {
            publisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L, SECOND));
            fail("A position must not be sent after availability is lost.");
        } catch (IOException expected) {
            assertEquals("Location or notification unavailable", expected.getMessage());
            assertFalse(transport.sent);
        }
    }

    @Test
    public void availabilityLossBeforeWritingPreventsPositionSend() throws Exception {
        FakeTransport transport = new FakeTransport();
        boolean[] available = { true };
        LostPersonDebugPositionPublisher publisher = new LostPersonDebugPositionPublisher(transport, () -> 2 * SECOND, () -> {
            if (!available[0]) throw new IOException("Location or notification unavailable");
        });
        transport.beforeSend = () -> available[0] = false;
        try {
            publisher.publish(new LostPersonFixBuffer.Fix(0, 0, 12, 1767261600000L, SECOND));
            fail("A position must not be sent after availability is lost.");
        } catch (IOException expected) {
            assertEquals("Location or notification unavailable", expected.getMessage());
            assertFalse(transport.sent);
        }
    }
}
