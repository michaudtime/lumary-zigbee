#pragma once
#include "light_state.h"

// Thin adapter between the Arduino Zigbee stack and light_state. Everything
// with real decision-making lives in light_state.h (which is host-tested);
// this file only wires the callbacks up and owns the endpoint.

// Brings up the Zigbee stack and the light endpoint. Non-blocking: the light
// renders locally whether or not a network is ever joined.
void zigbee_light_init();

// Call every loop(). Handles work that can only happen after joining, such as
// the first OTA query.
void zigbee_light_loop();

// Live state, updated from Zigbee callbacks. One object, two independent
// halves -- see FixtureState in light_state.h.
const FixtureState* zigbee_light_state();

// Mirrors the current state back to the coordinator after a local change, so
// Home Assistant / Z2M don't show stale values.
void zigbee_light_report();

// True while the Identify blink overlay is active at `now` (millis).
// Clears the stored deadline once it expires so it cannot wrap active later.
bool zigbee_light_identify_active(uint32_t now);

// Goes up by one on every successful custom-slot write (save / name / clear).
// The render loop watches it so overwriting the slot that is running shows on
// the ring within a frame, without waiting for a scene change. Written on the
// Zigbee task, read on the Arduino loop task -- single aligned word, no lock.
uint32_t zigbee_light_slot_epoch();
