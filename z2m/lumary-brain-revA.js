// Zigbee2MQTT external converter for the lumary-brain rev A controller.
//
// Install: copy to Z2M's `data/external_converters/` and restart Z2M. Written
// against Z2M 2.13.0 / zigbee-herdsman-converters 26.90.0 (ESM, modernExtend).
//
// Without this, Z2M generates a definition from the standard clusters and the
// light works fine -- but cluster 0xFC00 is unknown to it, so the eight effects
// stay unreachable.
//
// The firmware side is documented in
// docs/superpowers/specs/2026-08-15-effect-selection-design.md.

import {Zcl} from 'zigbee-herdsman';
import * as m from 'zigbee-herdsman-converters/lib/modernExtend';
import * as exposes from 'zigbee-herdsman-converters/lib/exposes';
import * as tz from 'zigbee-herdsman-converters/converters/toZigbee';

const e = exposes.presets;
const ea = exposes.access;

// Wire value for "not running an effect". Must match LIGHT_EFFECT_NONE in
// src/light_state.h. Home Assistant's effect list has no null member -- an
// effect is just a string from `effect_list` -- so "no effect" has to be a
// value like any other, both in the dropdown and on the air.
const EFFECT_NONE = 0xff;

// src/slot_command.h: SLOT_FIRST 6, SLOT_COUNT 10. A user-facing slot N
// (custom_N, N = 1..10) runs on wire index N+5; wireOf()/userOf() below are
// the only place that mapping lives.
const SLOT_FIRST = 6;
const SLOT_COUNT = 10;
const wireOf = (userSlot) => userSlot + SLOT_FIRST - 1; // 1 -> 6 ... 10 -> 15
const userOf = (wireSlot) => wireSlot - SLOT_FIRST + 1; // 6 -> 1 ... 15 -> 10

// Index order must match EffectType in src/effect_params.h. The names are the
// firmware's kEffects[].name, lowercased. `none` leads because that is the
// order Home Assistant renders the dropdown in.
//
// `static_white` and `static_color` were removed when the fixture split into
// two entities: white is now the Downlight entity on endpoint 1, and a solid
// ring colour is `none` with a colour set.
const EFFECTS = {
    none: EFFECT_NONE,
    warm_gradient: 0,
    color_gradient: 1,
    breathing: 2,
    color_cycle: 3,
    chase: 4,
    nightlight: 5,
    // Custom slots: wire indices SLOT_FIRST..SLOT_FIRST+SLOT_COUNT-1, which is
    // what the firmware's slot store keys them by. The names are deliberately
    // not user-chosen here -- the device stores the 12-char name separately
    // (setSlotName) and Home Assistant shows custom_1..custom_10 (spec §8).
    custom_1: wireOf(1),
    custom_2: wireOf(2),
    custom_3: wireOf(3),
    custom_4: wireOf(4),
    custom_5: wireOf(5),
    custom_6: wireOf(6),
    custom_7: wireOf(7),
    custom_8: wireOf(8),
    custom_9: wireOf(9),
    custom_10: wireOf(10),
};

const nameFor = (index) => Object.keys(EFFECTS).find((k) => EFFECTS[k] === index);

// Named `effect` rather than something of our own, because that exact name is
// what makes this a first-class light control instead of a side entity: Z2M's
// Home Assistant discovery collects every enum expose named `effect` and folds
// their values into the light's `effect_list`, which is what puts the dropdown
// inside the light card and makes `light.turn_on(effect: ...)`, scene capture
// and voice control work. Under any other name it is only ever a `select`.
const fzEffect = {
    cluster: 'lumary',
    type: ['attributeReport', 'readResponse'],
    convert: (model, msg) => {
        if (msg.data.effect === undefined) return;
        // The key must be `effect_ring`, not `effect`: the expose below is
        // `.withEndpoint('ring')`, and real zigbee-herdsman-converters
        // rewrites an endpoint-scoped expose's `property` from `effect` to
        // `effect_${endpoint}` (the same rewrite postfixWithEndpointName does
        // at read time). Home Assistant reads value_json.effect_ring, so
        // returning `effect` here means every device-originated read --
        // including the rejoin read below -- writes a property nothing
        // consumes. Hardcoded rather than computed via
        // postfixWithEndpointName: that helper resolves the endpoint name
        // from msg.endpoint against the definition's endpoint map, which
        // would need a much heavier stub to test, and this cluster only ever
        // exists on the ring endpoint -- there is nothing to actually
        // compute.
        return {effect_ring: nameFor(msg.data.effect) ?? msg.data.effect};
    },
};

const tzEffect = {
    key: ['effect'],
    convertSet: async (entity, key, value, meta) => {
        const index = EFFECTS[value];
        if (index === undefined) {
            throw new Error(`effect: unknown effect '${value}'`);
        }
        // Selection is a command rather than an attribute write -- see the spec;
        // the attribute is read-only and reports what is currently running.
        await entity.command('lumary', 'setEffect', {effect: index}, {});
        if (index >= SLOT_FIRST && index < SLOT_FIRST + SLOT_COUNT) {
            // Custom slot: the firmware silently ignores a selection of an empty
            // slot -- the ring keeps running whatever it ran -- so optimistic
            // state would be a lie. Read the attribute back and let the device
            // tell the truth (Review Focus 2).
            await entity.read('lumary', ['effect']);
            return;
        }
        return {state: {effect: value}};
    },
    convertGet: async (entity) => {
        await entity.read('lumary', ['effect']);
    },
};

// Setting a colour or colour temperature takes the fixture out of effect mode,
// so the effect control has to follow it to `none` or it goes on naming an
// effect that stopped running -- Home Assistant showing "chase" over a static
// colour. The firmware does exactly this to its attribute, but that attribute
// cannot be reported (see LumaryLight::publishState), so the device has no way
// to volunteer the change. Mirroring it here keeps HA honest with no round trip.
//
// Definition-level toZigbee converters are matched ahead of extend-provided
// ones and the first match wins, so this takes precedence over the one light()
// installs -- which it then delegates to for the actual colour work.
// Narrowed to `color` only: colour temperature now belongs to the Downlight
// entity (endpoint 1), which has no effects at all, and the firmware
// deliberately does not clear the ring's effect attribute on a colour-
// temperature write (on_downlight_change_temp never calls
// publish_effect_attr()). Keeping color_temp/color_temp_percent here would
// make the converter report `effect: none` for the ring while an effect is
// still running, just because someone changed the downlight's white balance.
const tzColorClearsEffect = {
    key: ['color'],
    convertSet: async (entity, key, value, meta) => {
        const result = await tz.light_color_colortemp.convertSet(entity, key, value, meta);
        return {...result, state: {...result?.state, effect: 'none'}};
    },
    convertGet: async (entity, key, meta) => {
        await tz.light_color_colortemp.convertGet(entity, key, meta);
    },
};

// ── the slot API ─────────────────────────────────────────────────────────────
// Helper-facing MQTT keys that the designer page drives; deliberately NOT
// exposed -- they are transport, not Home Assistant entities. Z2M routes a set
// payload key to any toZigbee converter claiming it, exposed or not
// (lib/extension/publish.ts matches `c.key.includes(key)` with no expose
// check), so these work without one.
//
// User-facing slots are 1..10; the wire carries SLOT_FIRST..+9
// (src/slot_command.h). wireOf()/userOf() above are the only place that
// mapping lives. Everything is validated here, at the trust boundary -- the
// firmware validates again, and rejects rather than clamps.

const checkSlot = (slot) => {
    if (!Number.isInteger(slot) || slot < 1 || slot > SLOT_COUNT) {
        throw new Error(`slot: expected an integer 1..${SLOT_COUNT}, got ${JSON.stringify(slot)}`);
    }
    return wireOf(slot);
};

const checkRecipe = (recipe) => {
    if (!Array.isArray(recipe) || recipe.length !== 27 ||
            recipe.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) {
        throw new Error('recipe: expected 27 integers 0..255 (EffectRecipe, src/effect_recipe.h)');
    }
    return recipe;
};

const checkName = (name) => {
    if (typeof name !== 'string' || name.length > 12 || !/^[\x20-\x7e]*$/.test(name)) {
        throw new Error('name: expected at most 12 printable ASCII characters');
    }
    return name;
};

const checkSeq = (seq) => {
    if (!Number.isInteger(seq) || seq < 0 || seq > 255) {
        throw new Error(`seq: expected an integer 0..255, got ${JSON.stringify(seq)}`);
    }
    return seq;
};

// All slot commands go to endpoint 2 -- the ring owns the custom cluster and
// the firmware only listens for cluster commands there. meta.device is the
// herdsman Device (Z2M's publish.ts passes `re.zh`), so getEndpoint(2) is
// deterministic where the `entity` argument depends on Z2M's topic routing.
const ringEndpoint = (meta) => {
    const endpoint = meta?.device?.getEndpoint?.(2);
    if (!endpoint) throw new Error('ring endpoint (2) is unavailable');
    return endpoint;
};

const tzSlotSave = {
    key: ['slot_save'],
    convertSet: async (entity, key, value, meta) => {
        const slot = checkSlot(value?.slot);
        const recipe = checkRecipe(value?.recipe);
        await ringEndpoint(meta).command('lumary', 'saveRecipe', {slot, recipe}, {});
    },
};

const tzSlotName = {
    key: ['slot_name'],
    convertSet: async (entity, key, value, meta) => {
        const slot = checkSlot(value?.slot);
        const name = checkName(value?.name);
        await ringEndpoint(meta).command('lumary', 'setSlotName', {slot, name}, {});
    },
};

const tzSlotGet = {
    key: ['slot_get'],
    convertSet: async (entity, key, value, meta) => {
        const slot = checkSlot(value?.slot);
        const seq = checkSeq(value?.seq);
        await ringEndpoint(meta).command('lumary', 'getSlot', {seq, slot}, {});
    },
};

const tzSlotGetName = {
    key: ['slot_get_name'],
    convertSet: async (entity, key, value, meta) => {
        const slot = checkSlot(value?.slot);
        const seq = checkSeq(value?.seq);
        await ringEndpoint(meta).command('lumary', 'getSlotName', {seq, slot}, {});
    },
};

const tzSlotClear = {
    key: ['slot_clear'],
    convertSet: async (entity, key, value, meta) => {
        const slot = checkSlot(value?.slot);
        const ring = ringEndpoint(meta);
        await ring.command('lumary', 'clearSlot', {slot}, {});
        // Clearing the running slot makes the light fall back to a built-in, and
        // it cannot report that itself.
        await ring.read('lumary', ['effect']);
    },
};

// Device -> coordinator reports. Herdsman names a device-sent cluster command
// event `command<Name>` after the commandsResponse entry's `name` field, and
// Z2M filters fromZigbee converters by cluster+type (lib/extension/receive.ts),
// so these match on those event types.
//
// The firmware's report layout is [seq][slot][occupied][len][data...]; the len
// byte IS the length prefix herdsman's OCTET_STR/CHAR_STR reader consumes, so
// the cluster definition declares recipe/name without a separate length
// parameter and the bytes line up positionally. Wire slot -> user slot happens
// here, the one place reports cross back over.

const fzSlotReport = {
    cluster: 'lumary',
    type: ['commandSlotReport'],
    convert: (model, msg) => {
        const d = msg.data;
        return {
            slot_report: {
                seq: d.seq,
                slot: userOf(d.slot),
                occupied: !!d.occupied,
                recipe: d.recipe ? Array.from(d.recipe) : [],
            },
        };
    },
};

const fzSlotNameReport = {
    cluster: 'lumary',
    type: ['commandSlotNameReport'],
    convert: (model, msg) => {
        const d = msg.data;
        return {
            slot_name_report: {
                seq: d.seq,
                slot: userOf(d.slot),
                occupied: !!d.occupied,
                name: d.name ?? '',
            },
        };
    },
};

// Same reporting gap, the other symptom: after the light reboots it comes back
// running its stored effect, and Z2M is still showing whatever it last saw. One
// read on rejoin settles it. Written defensively about the event shape so a
// future signature change degrades to a no-op instead of throwing -- ZHC
// 26.90.0 passes a single {type, data} object.
const onEvent = async (event) => {
    if (event?.type !== 'deviceAnnounce' && event?.type !== 'start') return;
    // The effect cluster is on endpoint 2 -- the ring owns the effects.
    const endpoint = event?.data?.device?.getEndpoint?.(2);
    if (!endpoint) return;
    try {
        await endpoint.read('lumary', ['effect']);
    } catch {
        // Out of range or not joined yet; the next announce retries.
    }
};

export default {
    zigbeeModel: ['LumaryBrainRevA'],
    model: 'LumaryBrainRevA',
    vendor: 'Lumary',
    description: 'ESP32-H2 Zigbee controller for Lumary 6" RGBAI recessed light',
    icon: 'device_icons/lumary-brain-revA.png',
    // Two endpoints, two Home Assistant light entities under one device. The
    // downlight keeps endpoint 1 so existing switch bindings land on the main
    // light; the ring is the new endpoint 2.
    endpoint: (device) => ({downlight: 1, ring: 2, default: 1}),
    meta: {
        multiEndpoint: true,
        // Z2M's HA discovery (lib/extension/homeassistant.ts, the `case "light"` block)
        // builds each light's effect_list from every enum expose named `effect`
        // anywhere on the DEVICE, not just the ones scoped to that light's own
        // endpoint -- `allExposes.filter(isEnumExpose).filter((e) => e.name ===
        // 'effect')`, with no endpoint filter at all. So `effect: false` on the
        // downlight's m.light() call above (which only stops light() contributing
        // its OWN effect expose) does nothing to stop the ring's `effect` expose
        // from being unioned into the downlight's card too.
        //
        // This is the hook Z2M offers for exactly that case: it runs once per
        // light's discovery payload, after Z2M has already built effect/effect_list
        // onto it. `payload.object_id` is NOT the fixed `light_${endpointName}`
        // internal config id -- a few lines before this call, Z2M rewrites it to
        // `<device friendly name, lowercased, spaces->underscores>_<suffix>` (see
        // homeassistant.ts: `payload.object_id = devicePayload.name...` then
        // appends `config.object_id`'s suffix after its first underscore). So it
        // varies per device/friendly-name and can only be matched by suffix, not
        // by the exact string `light_downlight` -- that was this fix's first,
        // wrong attempt: it silently matched nothing and shipped a no-op, caught
        // only by checking live against a real device rather than the stub suite.
        // Verified against Z2M 2.13.0's homeassistant.ts.
        overrideHaDiscoveryPayload: (payload) => {
            if (payload.object_id?.endsWith('_downlight')) {
                delete payload.effect;
                delete payload.effect_list;
                payload.icon = 'mdi:light-recessed';
            } else if (payload.object_id?.endsWith('_ring') && !payload.object_id?.endsWith('_effect_ring')) {
                payload.icon = 'mdi:circle-outline';
            }
        },
    },
    extend: [
        // `effect: false` because light() otherwise exposes the standard
        // Identify trigger-effects (blink, breathe, okay, ...) and wires them to
        // genIdentify.triggerEffect, which this firmware has no handler for --
        // the Arduino library surfaces onIdentify() only. Since HA unions every
        // enum expose named `effect` into one list, leaving it on would hand the
        // light card dead entries alongside the real effects.
        //
        // `powerOnBehavior: false` for the same reason: light() exposes it by
        // default, and the firmware does not implement StartUpOnOff (0x4003)
        // yet, so the control would be there and do nothing. The Z2M log has
        // this one confirmed from the bench:
        //
        //     Publish 'set' 'power_on_behavior' to 'Overhead light test'
        //     failed: 'device does not support power on behaviour'
        //
        // For the downlight's colorTemp.startup: asking for colorTemp makes light()
        // add a `color_temp_startup` control backed by StartUpColorTemperature
        // (Colour 0x4010), which the firmware does not implement:
        //
        //     lightingColorCtrl.write({"startUpColorTemperature":370})
        //     failed (Status 'UNSUPPORTED_ATTRIBUTE')
        //
        // Turning it off leaves `color_temp` itself untouched. All three come
        // back on together when power-on behaviour is implemented properly.
        //
        // Endpoint 1: the inner CW/WW white string. Colour temperature only --
        // it has no colour dice. Mireds match CCT_MIRED_COOL/WARM in
        // src/light_state.h: 6500 K and 2700 K.
        m.light({
            endpointNames: ['downlight'],
            colorTemp: {range: [154, 370], startup: false},
            color: false,
            effect: false,
            powerOnBehavior: false,
        }),
        // Endpoint 2: the outer RGB ring. No colour temperature -- it has no
        // white die, and advertising CCT would expose a control that lies.
        m.light({
            endpointNames: ['ring'],
            color: {modes: ['xy']},
            effect: false,
            powerOnBehavior: false,
        }),
        // The commissioning button: blinks the ring blue so you can tell which
        // can in the ceiling you are looking at. Exposes an enum named
        // `identify`, so unlike the stock Identify trigger-effects it cannot be
        // folded into the light's effect_list.
        m.identify(),
        m.deviceAddCustomCluster('lumary', {
            name: 'lumary',
            ID: 0xfc00,
            attributes: {
                effect: {ID: 0x0000, type: Zcl.DataType.UINT8},
            },
            // Coordinator -> device. Parameter order IS the wire layout:
            // herdsman serializes parameters in declaration order and the
            // firmware parses positionally (src/slot_command.h). OCTET_STR /
            // CHAR_STR carry their own length prefix, which is what lines up
            // with the firmware's [len] bytes. Command IDs match src/config.h.
            commands: {
                setEffect: {
                    ID: 0x00,
                    parameters: [{name: 'effect', type: Zcl.DataType.UINT8}],
                },
                saveRecipe: {
                    ID: 0x01,
                    parameters: [
                        {name: 'slot', type: Zcl.DataType.UINT8},
                        {name: 'recipe', type: Zcl.DataType.OCTET_STR},
                    ],
                },
                setSlotName: {
                    ID: 0x02,
                    parameters: [
                        {name: 'slot', type: Zcl.DataType.UINT8},
                        {name: 'name', type: Zcl.DataType.CHAR_STR},
                    ],
                },
                getSlot: {
                    ID: 0x03,
                    parameters: [
                        {name: 'seq', type: Zcl.DataType.UINT8},
                        {name: 'slot', type: Zcl.DataType.UINT8},
                    ],
                },
                getSlotName: {
                    ID: 0x04,
                    parameters: [
                        {name: 'seq', type: Zcl.DataType.UINT8},
                        {name: 'slot', type: Zcl.DataType.UINT8},
                    ],
                },
                clearSlot: {
                    ID: 0x05,
                    parameters: [{name: 'slot', type: Zcl.DataType.UINT8}],
                },
            },
            // Device -> coordinator. Herdsman resolves these by ID and names
            // the event `command<name>`; the `name` field is what the fz
            // converters below match on. The firmware's [len] byte is the
            // OCTET_STR / CHAR_STR length prefix herdsman reads -- see the
            // slot_command.h report layouts in src/config.h.
            commandsResponse: {
                slotReport: {
                    name: 'slotReport',
                    ID: 0x01,
                    parameters: [
                        {name: 'seq', type: Zcl.DataType.UINT8},
                        {name: 'slot', type: Zcl.DataType.UINT8},
                        {name: 'occupied', type: Zcl.DataType.BOOLEAN},
                        {name: 'recipe', type: Zcl.DataType.OCTET_STR},
                    ],
                },
                slotNameReport: {
                    name: 'slotNameReport',
                    ID: 0x02,
                    parameters: [
                        {name: 'seq', type: Zcl.DataType.UINT8},
                        {name: 'slot', type: Zcl.DataType.UINT8},
                        {name: 'occupied', type: Zcl.DataType.BOOLEAN},
                        {name: 'name', type: Zcl.DataType.CHAR_STR},
                    ],
                },
            },
        }),
    ],
    fromZigbee: [fzEffect, fzSlotReport, fzSlotNameReport],
    toZigbee: [tzEffect, tzColorClearsEffect, tzSlotSave, tzSlotName, tzSlotGet, tzSlotGetName, tzSlotClear],
    onEvent,
    // Zigbee OTA. This is a definition PROPERTY, not a modern extend -- there is
    // no `m.ota()` in zigbee-herdsman-converters, and calling one makes Z2M
    // reject the whole file as invalid. `ota` is declared on the definition
    // (see Definition.ota in zigbee-herdsman-converters/lib/types) and is
    // additionally accepted as an option by light() and onOff().
    //
    // Device-scoped rather than endpoint-scoped, which matches the firmware:
    // one OTA client, registered on endpoint 1 by `addOTAClient` in
    // src/zigbee_light.cpp, because the spec allows one per device. Without
    // this the device queries for an image on every join and Z2M has nothing to
    // answer with -- no `update` entity, no image served, and the firmware side
    // looking perfectly healthy throughout.
    //
    // Z2M matches images on manufacturer code + image type (both from
    // src/config.h) and only offers versions above the running ZB_FW_VERSION.
    ota: true,
    exposes: [
        e
            .enum('effect', ea.ALL, Object.keys(EFFECTS))
            .withEndpoint('ring')
            .withDescription(
                'Which effect the accent ring runs: a built-in, or one of the ten ' +
                'custom slots (custom_1..custom_10) whose recipes the designer ' +
                'pushes to the light. Selecting an empty custom slot is rejected by ' +
                'the light -- it keeps running whatever it ran, and the dropdown ' +
                'reads back the effect that is actually running. Setting a colour on ' +
                'the ring exits the effect and shows that colour instead, which reads ' +
                'back as `none`; selecting `none` does the same thing without ' +
                'changing the colour. The downlight is a separate entity and has no ' +
                'effects.',
            ),
    ],
};
