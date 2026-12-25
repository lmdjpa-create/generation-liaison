package com.generationliaison.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class LostPersonFixPolicyTest {
    @Test
    public void acceptsFreshFixAndRejectsStaleOrFutureFix() {
        assertTrue(LostPersonFixPolicy.usable(48, 2, 15, 1000, 1000000000L, 2000000000L));
        assertFalse(LostPersonFixPolicy.usable(48, 2, 15, 1000, 1000000000L, 12000000000L));
        assertFalse(LostPersonFixPolicy.usable(48, 2, 15, 1000, 3000000000L, 2000000000L));
    }

    @Test
    public void rejectsInvalidCoordinatesAccuracyAndTime() {
        assertFalse(LostPersonFixPolicy.usable(91, 2, 15, 1000, 1, 2));
        assertFalse(LostPersonFixPolicy.usable(48, Double.NaN, 15, 1000, 1, 2));
        assertFalse(LostPersonFixPolicy.usable(48, 2, -1, 1000, 1, 2));
        assertFalse(LostPersonFixPolicy.usable(48, 2, Float.POSITIVE_INFINITY, 1000, 1, 2));
        assertFalse(LostPersonFixPolicy.usable(48, 2, 15, 0, 1, 2));
    }

    @Test
    public void prefersMoreAccurateFixAndNewestOnTie() {
        assertTrue(LostPersonFixPolicy.better(10, 1, 20, 2, 2));
        assertTrue(LostPersonFixPolicy.better(10, 2, 10, 1, 2));
        assertFalse(LostPersonFixPolicy.better(20, 2, 10, 1, 2));
    }

    @Test
    public void staleFixDoesNotBlockLessAccurateFreshFix() {
        long previous = 1000000000L;
        long now = 12000000000L;
        assertFalse(LostPersonFixPolicy.fresh(previous, now));
        assertTrue(LostPersonFixPolicy.better(40, now, 20, previous, now));
        assertTrue(LostPersonFixPolicy.fresh(2000000000L, now));
        assertFalse(LostPersonFixPolicy.better(40, now, 20, 2000000000L, now));
    }
}
