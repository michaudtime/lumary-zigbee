#include <Arduino.h>
#include "esp_task_wdt.h"
#include "config.h"
#include "led_driver.h"
#include "effects.h"
#include "effect_params.h"
#include "effect_recipe.h"
#include "recipe_render.h"
#include "light_state.h"
#include "brightness.h"
#include "scene_store.h"
#include "slot_store.h"
#include "zigbee_light.h"
#include "identify.h"

static CRGB leds[RING_NUM_LEDS];

// There was a MAX_BRIGHTNESS ceiling of 24/255 here, clamped ahead of every
// effect to protect rev A's +4V7 traces -- routed at 0.2 mm rather than 0.5 mm
// because KiCad dropped the Power net class before routing (a1270ba), giving
// ~0.74 A at a 10 C rise.
//
// Removed 2026-08-15 after bench measurement retired the premise, and because
// the clamp sat ahead of every effect it also throttled the inner white string
// to ~9% duty -- the fixture's main light source, whose current never touches
// that trace at all. See docs/superpowers/specs/
// 2026-08-15-remove-rev-a-brightness-ceiling-design.md and hardware/calcs.md.
//
//   ring at full brightness   0.48 A measured (1.2 A had been assumed), cold or
//                             warm, with no measurable trace heating in 3 runs
//   white at 100% duty        Q2 at 37 C after 15 min (Task 6.3)
//
// Still unverified in service, and what Task 6.4 must check: the L-SD8E1's
// spare 4.7 V capacity. If that rail cannot carry ring + module, the symptom is
// the ring dimming or glitching rather than an MCU brownout -- the LDO has
// ~1.2 V of margin. A ring-only cap belongs here if that turns out to be real;
// note a global clamp would be the wrong fix, since it throttles white too.

// Set to 1 to cycle every effect on a timer with no Zigbee network, for
// bench-testing the LED path over USB before the light is joined.
#define BENCH_DEMO_MODE 0

#define FRAME_INTERVAL_MS 16

void setup() {
    Serial.begin(115200);
    // Sets the white duty to 0 before the up-to-1 s USB wait below, so a
    // restart on mains -- including an OTA recovery restart -- holds the
    // downlight dark instead of letting the L-SD8E1 run it full on until the
    // wait ends; only the ROM/bootloader window (~0.3 s) remains ungated.
    // led_driver_init() only touches SPI2/LEDC GPIO config from config.h, so
    // it needs nothing setup() would otherwise have done first.
    led_driver_init();

    // Bounded, NOT `while (!Serial)`. The build sets ARDUINO_USB_CDC_ON_BOOT=1,
    // so Serial is the USB CDC and stays false until a host enumerates it -- an
    // unbounded wait means setup() never returns on a fixture running from mains
    // with no USB attached. Found on the bench 2026-08-18, on the first cold
    // boot this board ever had without a PC attached.
    for (uint32_t t0 = millis(); !Serial && millis() - t0 < 1000; ) delay(10);
    Serial.println("boot ok");

    // Arm the app watchdog before anything that could hang. This is not
    // theoretical: Zigbee.begin() has hung outright before during bring-up
    // (bisected 2026-08-15, see zigbee_light.cpp) rather than returning an
    // error, and the only recovery for a fixture already in the ceiling is
    // physical USB access -- there is no OTA/BLE fallback (see README). A
    // reboot beats a permanent hang. esp_task_wdt_init() fails with
    // ESP_ERR_INVALID_STATE if the Arduino core already started a default
    // TWDT, in which case reconfigure it to this timeout instead.
    esp_task_wdt_config_t wdt_config = {};
    wdt_config.timeout_ms    = WDT_TIMEOUT_MS;
    wdt_config.idle_core_mask = 0;
    wdt_config.trigger_panic = true;
    if (esp_task_wdt_init(&wdt_config) == ESP_ERR_INVALID_STATE) {
        esp_task_wdt_reconfigure(&wdt_config);
    }
    esp_task_wdt_add(nullptr);   // watch this task -- setup() and loop() both run on it

    scene_store_init();
    slot_store_init();
    Serial.println("LED driver init ok");

#if !BENCH_DEMO_MODE
    zigbee_light_init();
#endif
}

void loop() {
    static uint32_t frame_start  = 0;
    static uint32_t effect_start = 0;
    static uint8_t  shown_scene  = 0xFF;        // forces a load on first frame
    static uint32_t shown_epoch  = 0xFFFFFFFF;  // forces a load on first frame
    static EffectRecipe recipe;                  // cached running recipe

    esp_task_wdt_reset();

#if !BENCH_DEMO_MODE
    zigbee_light_loop();
#endif

    const uint32_t now = millis();
    if (now - frame_start < FRAME_INTERVAL_MS) return;
    frame_start = now;

#if BENCH_DEMO_MODE
    static uint8_t demo_idx = 0;
    if (now - effect_start > 5000) {
        demo_idx     = (demo_idx + 1) % RECIPE_BUILTIN_COUNT;
        effect_start = now;
        Serial.printf("Effect recipe: %u\n", demo_idx);
    }
    recipe_render(kDefaultRecipes[demo_idx], now - effect_start, 255, true, leds, RING_NUM_LEDS);
    led_driver_show(leds, RING_NUM_LEDS);
    return;
#else
    const FixtureState* s = zigbee_light_state();

    // Reload the running recipe when the selection changes OR when a slot
    // write bumps the epoch (overwriting the running slot must show within a
    // frame). The animation clock restarts only on a scene change -- an
    // overwrite should not jump the pattern back to frame 0.
    const uint32_t epoch = zigbee_light_slot_epoch();
    if (s->ring.scene != shown_scene || epoch != shown_epoch) {
        const bool scene_changed = (s->ring.scene != shown_scene);
        shown_scene = s->ring.scene;
        shown_epoch = epoch;
        if (scene_changed) effect_start = now;
        if (s->ring.scene < EFFECT_COUNT) {
            recipe = kDefaultRecipes[s->ring.scene];
        } else if (!slot_store_load(s->ring.scene, &recipe)) {
            recipe = kDefaultRecipes[0];   // slot vanished under us; fall back
        }
    }

    const bool on  = s->ring.on;
#endif

    // Identify overrides whatever is running, without disturbing it: FixtureState
    // is untouched, so when the deadline passes the next frame resumes normally.
    // Bench demo mode compiles out zigbee_light_* entirely, so the accessor is
    // not available to link against there.
#if BENCH_DEMO_MODE
    const bool identifying = false;
#else
    const bool identifying = identify_active(now, zigbee_light_identify_until());
#endif

    if (identifying) {
        // Identify is a whole-fixture "which can is this": the ring blinks blue
        // and the downlight goes dark for the duration, because a lit downlight
        // washes the blue out. Neither state is touched, so the next frame
        // after the deadline resumes both by itself.
        fx_identify(now, leds);
        led_driver_set_cw(0);
        led_driver_set_ww(0);
    } else {
#if !BENCH_DEMO_MODE
        if (s->ring.mode == MODE_COLOR) {
            fx_ring_solid(ring_solid_params(&s->ring), leds, on);
        } else {
            recipe_render(recipe, now - effect_start, s->ring.level, on, leds, RING_NUM_LEDS);
        }

        const WhiteMix w = white_mix_gamma(downlight_level(&s->down), s->down.cct);
        led_driver_set_ww(w.ww);
        led_driver_set_cw(w.cw);
#endif
    }
    led_driver_show(leds, RING_NUM_LEDS);
}
