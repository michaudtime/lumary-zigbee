// Tests for z2m/lumary-brain-revA.js, run with nothing installed: ./loader.mjs
// swaps the zigbee-herdsman-converters imports for the stubs in ./stubs.
//
//     node z2m/test/converter.test.mjs
//
// The converter is the one piece of this project that needs maintenance across
// Z2M upgrades, and a typo in it is only visible after restarting Z2M and
// re-pairing. These checks pin the parts the firmware and Home Assistant both
// depend on: the effect names, the wire indices, and the fact that the expose
// is called `effect` -- which is what puts the dropdown in the light card
// rather than in a select entity of its own.
import assert from 'node:assert/strict';
import {register} from 'node:module';

register('./loader.mjs', import.meta.url);

const def = (await import('../lumary-brain-revA.js')).default;
const {calls} = await import('./stubs/modernExtend.mjs');
const {light_color_colortemp} = await import('./stubs/toZigbee.mjs');

let passed = 0;
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        console.log(`  ok    ${name}`);
        passed++;
    } catch (err) {
        console.log(`  FAIL  ${name}\n        ${err.message.split('\n').join('\n        ')}`);
        failed++;
    }
}

// ── the expose Home Assistant reads ───────────────────────────────────────
// Z2M's HA discovery collects every enum expose named `effect` and folds their
// values into the light's effect_list. Under any other name it stays a select.

const effect = def.exposes.find((x) => x.name === 'effect');

await test('exposes an enum named exactly `effect`', () => {
    assert.ok(effect, 'no expose named `effect`');
    assert.equal(effect.type, 'enum');
});

await test('effect is readable, not write-only like the Identify preset', () => {
    assert.equal(effect.access, 0b111);
});

await test('effect list is `none`, the six firmware effects, then custom_1..custom_10', () => {
    assert.deepEqual(effect.values, [
        'none', 'warm_gradient', 'color_gradient', 'breathing',
        'color_cycle', 'chase', 'nightlight',
        'custom_1', 'custom_2', 'custom_3', 'custom_4', 'custom_5',
        'custom_6', 'custom_7', 'custom_8', 'custom_9', 'custom_10',
    ]);
});

await test('effect expose is attached to the ring endpoint', () => {
    assert.equal(effect.endpoint, 'ring');
});

await test('effect expose property is postfixed to `effect_ring`', () => {
    // withEndpoint('ring') rewrites `property` the same way real ZHC does
    // (see stubs/exposes.mjs) -- this is the key Home Assistant actually
    // reads, and the one fzEffect must publish under (item 2).
    assert.equal(effect.property, 'effect_ring');
});

await test('the old effect_select expose is gone', () => {
    assert.equal(def.exposes.find((x) => x.name === 'effect_select'), undefined);
});

// ── light() must not contribute a second, dead effect list ────────────────

const lightCalls  = calls.filter((c) => c.fn === 'light');
const downArgs    = lightCalls.find((c) => c.args.endpointNames?.includes('downlight')).args;
const ringArgs    = lightCalls.find((c) => c.args.endpointNames?.includes('ring')).args;

await test('exposes exactly two lights, one per endpoint', () => {
    assert.equal(lightCalls.length, 2);
});

await test('the downlight carries colour temperature and no colour', () => {
    assert.deepEqual(downArgs.colorTemp.range, [154, 370]);
    assert.equal(downArgs.colorTemp.startup, false);
    assert.equal(downArgs.color, false);
});

await test('the ring carries colour and no colour temperature', () => {
    assert.deepEqual(ringArgs.color, {modes: ['xy']});
    assert.equal(ringArgs.colorTemp, undefined);
});

await test('both lights switch off the dead stock controls', () => {
    for (const args of [downArgs, ringArgs]) {
        assert.equal(args.effect, false);
        assert.equal(args.powerOnBehavior, false);
    }
});

await test('the endpoint map names both endpoints, with a default', () => {
    assert.deepEqual(def.endpoint({}), {downlight: 1, ring: 2, default: 1});
    assert.equal(def.meta.multiEndpoint, true);
});

// ── the downlight's card must not inherit the ring's effect list ──────────
// Z2M's HA discovery unions every `effect`-named expose device-wide into each
// light's effect_list with no endpoint filter (lib/extension/homeassistant.ts,
// `case "light"`), so `effect: false` on the downlight's m.light() call above
// does not stop this by itself. meta.overrideHaDiscoveryPayload is the hook
// Z2M runs afterwards, once per light's discovery payload.
//
// `payload.object_id` at that point is NOT the fixed `light_downlight` /
// `light_ring` internal config id -- Z2M rewrites it to
// `<device friendly name>_<suffix>` first (homeassistant.ts), so it varies per
// device. Real values from the bench fixture "Overhead light test" below;
// matching on the exact string `light_downlight` was this fix's first, wrong
// attempt, and it shipped as a silent no-op until checked against a real
// device rather than a synthetic payload.

await test('overrideHaDiscoveryPayload strips effect/effect_list from the downlight', () => {
    const payload = {object_id: 'overhead_light_test_downlight', effect: true, effect_list: ['none', 'chase']};
    def.meta.overrideHaDiscoveryPayload(payload);
    assert.equal(payload.effect, undefined);
    assert.equal(payload.effect_list, undefined);
});

await test('...but leaves the ring, which actually has the cluster, alone', () => {
    const payload = {object_id: 'overhead_light_test_ring', effect: true, effect_list: ['none', 'chase']};
    def.meta.overrideHaDiscoveryPayload(payload);
    assert.equal(payload.effect, true);
    assert.deepEqual(payload.effect_list, ['none', 'chase']);
    assert.equal(payload.icon, 'mdi:circle-outline');
});

await test('overrideHaDiscoveryPayload sets recessed/ring icons without clobbering effect_ring', () => {
    const downlight = {object_id: 'overhead_light_test_downlight'};
    def.meta.overrideHaDiscoveryPayload(downlight);
    assert.equal(downlight.icon, 'mdi:light-recessed');
    const effectSelect = {object_id: 'overhead_light_test_effect_ring', icon: 'mdi:palette'};
    def.meta.overrideHaDiscoveryPayload(effectSelect);
    assert.equal(effectSelect.icon, 'mdi:palette');
});

// ── identify ──────────────────────────────────────────────────────────────
// The commissioning button. Verified against zigbee-herdsman-converters
// 26.90.0: m.identify() exposes an enum named `identify`, not `effect`, so it
// cannot be unioned into the light's effect_list the way the stock Identify
// trigger-effects were.

await test('the converter asks for identify', () => {
    assert.ok(calls.find((c) => c.fn === 'identify'), 'm.identify() was never called');
});

// ── OTA ───────────────────────────────────────────────────────────────────────
// The firmware registers an OTA client on endpoint 1 and queries for an image
// on first join (`addOTAClient` / `requestOTAUpdate` in src/zigbee_light.cpp).
// Without `ota` declared here the device asks and Z2M has nothing to answer
// with, so the whole OTA path is dead from the coordinator side while looking
// healthy from the firmware side -- the state this repo was in until 2026-08-18.
//
// LIMIT OF THIS TEST: the suite runs against local stubs, so it can confirm the
// definition's SHAPE but never that zigbee-herdsman-converters actually accepts
// it. Adding a stub for an API and then asserting the stub was called proves
// only that the stub exists -- which is how `m.ota()` shipped and was rejected
// by Z2M at load time. Anything touching the ZHC surface needs a real Z2M load.

await test('the converter declares OTA support', () => {
    assert.equal(def.ota, true, 'definition is missing `ota: true`');
});

await test('OTA is a definition property, not an extend', () => {
    // Regression guard for a real failure: `m.ota()` was written here first and
    // Z2M marked the whole converter invalid, because zigbee-herdsman-converters
    // has no such export -- `ota` is declared on the definition, and accepted as
    // an option by light() and onOff(), but never as a standalone extend.
    assert.ok(
        !(def.extend ?? []).some((entry) => entry?.kind === 'ota'),
        'OTA must not be registered as a modern extend',
    );
});

await test('identify does not contribute a second `effect` expose', () => {
    // Collect exposes from both the static array and all extend entries.
    // extend entries' exposes may be absent, an array, or a function.
    const allExposes = [...(def.exposes ?? [])];
    for (const entry of def.extend ?? []) {
        let exposes = entry.exposes;
        if (typeof exposes === 'function') {
            exposes = exposes({}, {});
        }
        if (Array.isArray(exposes)) {
            allExposes.push(...exposes);
        }
    }
    const effects = allExposes.filter((x) => x.name === 'effect');
    assert.equal(effects.length, 1, `expected 1 expose named 'effect', got ${effects.length}`);
});

// ── selecting an effect ───────────────────────────────────────────────────

const tzEffect = def.toZigbee.find((c) => c.key.length === 1 && c.key[0] === 'effect');

await test('the effect converter is definition-level, so it beats light()\'s', () => {
    assert.ok(tzEffect, 'no toZigbee converter keyed on `effect`');
});

await test('selecting an effect sends setEffect with the firmware index', async () => {
    let sent;
    const entity = {command: async (cluster, cmd, payload) => { sent = {cluster, cmd, payload}; }};
    const res = await tzEffect.convertSet(entity, 'effect', 'color_cycle', {});
    assert.deepEqual(sent, {cluster: 'lumary', cmd: 'setEffect', payload: {effect: 3}});
    assert.deepEqual(res, {state: {effect: 'color_cycle'}});
});

await test('selecting `none` sends the 0xFF sentinel (LIGHT_EFFECT_NONE)', async () => {
    let sent;
    const entity = {command: async (cluster, cmd, payload) => { sent = payload; }};
    const res = await tzEffect.convertSet(entity, 'effect', 'none', {});
    assert.equal(sent.effect, 0xff);
    assert.deepEqual(res, {state: {effect: 'none'}});
});

await test('an unknown effect name is rejected rather than sent', async () => {
    let called = false;
    const entity = {command: async () => { called = true; }};
    await assert.rejects(() => tzEffect.convertSet(entity, 'effect', 'disco', {}), /unknown effect/);
    assert.equal(called, false, 'nothing should reach the device');
});

await test('reading the effect reads the custom cluster attribute', async () => {
    let read;
    await tzEffect.convertGet({read: async (cluster, attrs) => { read = {cluster, attrs}; }}, 'effect', {});
    assert.deepEqual(read, {cluster: 'lumary', attrs: ['effect']});
});

// ── reading state back ────────────────────────────────────────────────────

const fz = def.fromZigbee.find((c) => c.cluster === 'lumary');

// Published under `effect_ring`, not `effect`: withEndpoint('ring') rewrites
// the expose's property to that, and Home Assistant reads value_json under
// the exact property name the expose declares (item 2).

await test('an effect report maps the index back to its name, keyed `effect_ring`', () => {
    assert.deepEqual(fz.convert({}, {data: {effect: 4}}), {effect_ring: 'chase'});
});

await test('0xFF reads back as `none`, keyed `effect_ring`', () => {
    assert.deepEqual(fz.convert({}, {data: {effect: 0xff}}), {effect_ring: 'none'});
});

await test('an unrecognised index passes through rather than becoming undefined', () => {
    assert.deepEqual(fz.convert({}, {data: {effect: 99}}), {effect_ring: 99});
});

await test('a report carrying no effect field is ignored', () => {
    assert.equal(fz.convert({}, {data: {}}), undefined);
});

// ── the staleness fix ─────────────────────────────────────────────────────
// A colour command takes the fixture out of effect mode. The firmware knows,
// but cannot report it, so the converter mirrors the same transition.

const tzColor = def.toZigbee.find((c) => c.key.includes('color'));

await test('setting a colour drives effect back to `none`', async () => {
    const res = await tzColor.convertSet({}, 'color', {x: 0.5, y: 0.4}, {});
    assert.equal(res.state.effect, 'none');
});

await test('...without dropping what the delegate returned', async () => {
    const res = await tzColor.convertSet({}, 'color', {x: 0.5, y: 0.4}, {});
    assert.deepEqual(res.state.color, {x: 0.5, y: 0.4});
    assert.equal(res.readAfterWriteTime, 100);
});

// color_temp belongs to the downlight now, which has no effects, and the
// firmware deliberately does not clear the ring's effect attribute on a
// colour-temperature write -- so this converter must no longer claim that key
// (item 3). Z2M dispatches convertSet/convertGet to a converter by matching
// the key being set against `key`, so narrowing the list is what stops this
// wrapper from being invoked for color_temp at all in production.
await test('color_temp no longer clears the ring effect: only `color` is claimed', () => {
    assert.deepEqual(tzColor.key, ['color']);
});

await test('colour reads still delegate', async () => {
    light_color_colortemp.lastGet = undefined;
    await tzColor.convertGet({}, 'color', {});
    assert.equal(light_color_colortemp.lastGet, 'color');
});

// ── rejoin read-back ──────────────────────────────────────────────────────
// The attribute cannot be reported, so a reboot would otherwise leave Z2M
// showing whatever it last saw.

await test('deviceAnnounce reads the effect attribute back', async () => {
    let read;
    const device = {getEndpoint: () => ({read: async (cluster, attrs) => { read = {cluster, attrs}; }})};
    await def.onEvent({type: 'deviceAnnounce', data: {device}});
    assert.deepEqual(read, {cluster: 'lumary', attrs: ['effect']});
});

await test('an unreachable device on rejoin does not throw', async () => {
    const device = {getEndpoint: () => ({read: async () => { throw new Error('MAC no ack'); }})};
    await def.onEvent({type: 'deviceAnnounce', data: {device}});
});

await test('an unexpected event shape degrades to a no-op', async () => {
    await def.onEvent({type: 'stop', data: {ieeeAddr: '0x1'}});
    await def.onEvent(undefined);
    await def.onEvent({type: 'deviceAnnounce', data: {}});
});

// ── still agrees with the firmware ────────────────────────────────────────

await test('custom cluster is 0xFC00, attribute 0x0000, command 0x00', () => {
    const {name, definition} = calls.find((c) => c.fn === 'deviceAddCustomCluster');
    assert.equal(name, 'lumary');
    assert.equal(definition.ID, 0xfc00);
    assert.equal(definition.attributes.effect.ID, 0x0000);
    assert.equal(definition.commands.setEffect.ID, 0x00);
});

await test('the model still matches setManufacturerAndModel in the firmware', () => {
    assert.deepEqual(def.zigbeeModel, ['LumaryBrainRevA']);
    assert.equal(def.vendor, 'Lumary');
});

// ── selecting a custom effect reads the truth back ────────────────────────
// The firmware silently ignores a selection of an empty slot -- the ring keeps
// running whatever it ran -- so optimistic state for custom_N would be a lie
// (Review Focus 2). Selecting a custom effect must send the command AND read
// the attribute back; selecting a built-in stays optimistic with no read.

await test('selecting custom_1..custom_10 sends wire indices 6..15, then reads back', async () => {
    const recorded = [];
    const entity = {
        command: async (cluster, cmd, payload) => { recorded.push({cmd, payload}); },
        read: async (cluster, attrs) => { recorded.push({attrs}); },
    };
    for (const [name, wire] of [['custom_1', 6], ['custom_3', 8], ['custom_10', 15]]) {
        recorded.length = 0;
        const res = await tzEffect.convertSet(entity, 'effect', name, {});
        assert.deepEqual(recorded, [{cmd: 'setEffect', payload: {effect: wire}}, {attrs: ['effect']}]);
        assert.equal(res?.state, undefined, `${name} must not set optimistic state`);
    }
});

await test('selecting a built-in is unchanged: optimistic state, no read-back', async () => {
    const recorded = [];
    const entity = {
        command: async (cluster, cmd, payload) => { recorded.push({cmd, payload}); },
        read: async () => { recorded.push('read'); },
    };
    const res = await tzEffect.convertSet(entity, 'effect', 'chase', {});
    assert.deepEqual(recorded, [{cmd: 'setEffect', payload: {effect: 4}}]);
    assert.deepEqual(res, {state: {effect: 'chase'}});
});

// ── the slot API (helper-facing; deliberately not exposed) ────────────────
// Z2M routes a set payload key to any toZigbee converter claiming it, exposed
// or not (lib/extension/publish.ts matches `c.key.includes(key)` with no
// expose check), so these five keys work without exposes. User-facing slots
// are 1..10; the wire carries 6..15 and the +5 mapping lives in the
// converter only.

const tzFor = (key) => def.toZigbee.find((c) => c.key.includes(key));

const recordingEntity = () => {
    const sent = [];
    return {
        sent,
        command: async (cluster, cmd, payload) => { sent.push({cluster, cmd, payload}); },
        read: async (cluster, attrs) => { sent.push({cluster, read: attrs}); },
    };
};

// Slot commands must address endpoint 2 -- the ring owns the custom cluster.
const slotMeta = (entity) => ({
    device: {getEndpoint: (n) => { assert.equal(n, 2, 'slot commands must address endpoint 2'); return entity; }},
});

await test('slot_save maps user slot 1 to wire 6 and passes all 27 recipe bytes', async () => {
    const entity = recordingEntity();
    const recipe = Array.from({length: 27}, (_, i) => i);
    await tzFor('slot_save').convertSet(entity, 'slot_save', {slot: 1, recipe}, slotMeta(entity));
    assert.deepEqual(entity.sent, [{cluster: 'lumary', cmd: 'saveRecipe', payload: {slot: 6, recipe}}]);
});

await test('slot_save rejects a bad slot or recipe', async () => {
    const recipe27 = Array.from({length: 27}, (_, i) => i);
    const bad = [
        [{slot: 0, recipe: recipe27}, /slot/],
        [{slot: 11, recipe: recipe27}, /slot/],
        [{slot: 1, recipe: recipe27.slice(0, 26)}, /recipe/],
        [{slot: 1, recipe: [...recipe27.slice(0, 26), 256]}, /recipe/],
        [{slot: 1, recipe: [...recipe27.slice(0, 26), 1.5]}, /recipe/],
    ];
    for (const [value, pattern] of bad) {
        await assert.rejects(() => tzFor('slot_save').convertSet(undefined, 'slot_save', value, slotMeta(recordingEntity())), pattern);
    }
});

await test('slot_name rejects 13 chars and non-printable, accepts empty', async () => {
    const entity = recordingEntity();
    const meta = slotMeta(entity);
    await assert.rejects(() => tzFor('slot_name').convertSet(undefined, 'slot_name', {slot: 1, name: 'a'.repeat(13)}, meta), /name/);
    await assert.rejects(() => tzFor('slot_name').convertSet(undefined, 'slot_name', {slot: 1, name: 'bad\u0001name'}, meta), /name/);
    await tzFor('slot_name').convertSet(undefined, 'slot_name', {slot: 2, name: ''}, meta);
    await tzFor('slot_name').convertSet(undefined, 'slot_name', {slot: 2, name: 'x'.repeat(12)}, meta);
    assert.deepEqual(entity.sent.map((s) => s.payload), [{slot: 7, name: ''}, {slot: 7, name: 'x'.repeat(12)}]);
});

await test('slot_get passes seq through and maps the user slot to the wire', async () => {
    const entity = recordingEntity();
    const meta = slotMeta(entity);
    await tzFor('slot_get').convertSet(undefined, 'slot_get', {slot: 3, seq: 7}, meta);
    await tzFor('slot_get_name').convertSet(undefined, 'slot_get_name', {slot: 10, seq: 255}, meta);
    await tzFor('slot_clear').convertSet(undefined, 'slot_clear', {slot: 1}, meta);
    assert.deepEqual(entity.sent, [
        {cluster: 'lumary', cmd: 'getSlot', payload: {seq: 7, slot: 8}},
        {cluster: 'lumary', cmd: 'getSlotName', payload: {seq: 255, slot: 15}},
        {cluster: 'lumary', cmd: 'clearSlot', payload: {slot: 6}},
        // Clearing the running slot changes the effect; the light cannot report it.
        {cluster: 'lumary', read: ['effect']},
    ]);
    await assert.rejects(() => tzFor('slot_get').convertSet(undefined, 'slot_get', {slot: 1, seq: 300}, meta), /seq/);
});

// ── the device's slot reports ─────────────────────────────────────────────
// Herdsman names a device-sent cluster command event `command<Name>` after the
// commandsResponse entry's `name` field, and Z2M filters fromZigbee converters
// by cluster+type, so these match on those event types. Wire slot -> user slot
// happens here, the one place reports cross back over.

const fzFor = (type) => def.fromZigbee.find((c) => (Array.isArray(c.type) ? c.type : [c.type]).includes(type));

await test('fz slot_report maps wire slot 6 to user slot 1, keeps seq, bools occupied', () => {
    const out = fzFor('commandSlotReport').convert({}, {data: {seq: 42, slot: 6, occupied: 1, recipe: Buffer.from([1, 2, 3])}});
    assert.deepEqual(out, {slot_report: {seq: 42, slot: 1, occupied: true, recipe: [1, 2, 3]}});
});

await test('fz slot_report: an empty slot reads back occupied false, recipe []', () => {
    const out = fzFor('commandSlotReport').convert({}, {data: {seq: 7, slot: 15, occupied: 0, recipe: Buffer.from([])}});
    assert.deepEqual(out, {slot_report: {seq: 7, slot: 10, occupied: false, recipe: []}});
});

await test('fz slot_name_report: an empty name with occupied true stays occupied', () => {
    // Power lost between saveRecipe and setSlotName: the slot is occupied but
    // unnamed. It must read back occupied -- never "empty" (Review Focus 4).
    const out = fzFor('commandSlotNameReport').convert({}, {data: {seq: 9, slot: 6, occupied: 1, name: ''}});
    assert.deepEqual(out, {slot_name_report: {seq: 9, slot: 1, occupied: true, name: ''}});
});

// ── the slot API's wire contract ──────────────────────────────────────────
// Command IDs must match src/config.h; parameter ORDER is the wire layout --
// herdsman serializes/parses parameters in declaration order and the firmware
// parses positionally (src/slot_command.h).

await test('custom cluster definition sets name so herdsman matches fz converters', () => {
    const {definition} = calls.find((c) => c.fn === 'deviceAddCustomCluster');
    assert.equal(definition.name, 'lumary');
});

await test('the slot commands carry the firmware IDs from src/config.h', () => {
    const {definition} = calls.find((c) => c.fn === 'deviceAddCustomCluster');
    assert.equal(definition.commands.saveRecipe.ID, 0x01);
    assert.equal(definition.commands.setSlotName.ID, 0x02);
    assert.equal(definition.commands.getSlot.ID, 0x03);
    assert.equal(definition.commands.getSlotName.ID, 0x04);
    assert.equal(definition.commands.clearSlot.ID, 0x05);
    assert.equal(definition.commandsResponse.slotReport.ID, 0x01);
    assert.equal(definition.commandsResponse.slotNameReport.ID, 0x02);
});

await test('command parameters are declared in the firmware\'s positional order', () => {
    const {definition} = calls.find((c) => c.fn === 'deviceAddCustomCluster');
    const names = (cmd) => cmd.parameters.map((p) => p.name);
    assert.deepEqual(names(definition.commands.saveRecipe), ['slot', 'recipe']);
    assert.deepEqual(names(definition.commands.setSlotName), ['slot', 'name']);
    assert.deepEqual(names(definition.commands.getSlot), ['seq', 'slot']);
    assert.deepEqual(names(definition.commands.getSlotName), ['seq', 'slot']);
    assert.deepEqual(names(definition.commands.clearSlot), ['slot']);
    assert.deepEqual(names(definition.commandsResponse.slotReport), ['seq', 'slot', 'occupied', 'recipe']);
    assert.deepEqual(names(definition.commandsResponse.slotNameReport), ['seq', 'slot', 'occupied', 'name']);
});

console.log(`\n${passed + failed} checks, ${failed} failure${failed === 1 ? '' : 's'}`);
console.log(failed ? 'FAILED' : 'OK');
process.exit(failed ? 1 : 0);
