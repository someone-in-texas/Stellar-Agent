# Stellar SDK 17 migration guide

Stellar Agent 0.7.0 targets [Stellar SDK 17.5.0](https://github.com/stellar/js-stellar-sdk/releases/tag/v17.5.0) and requires Node.js 22.12.0 or newer. The CLI JSON envelopes and command names remain stable.

The following migration notes apply to consumers moving from SDK 16. Existing SDK 17 consumers should also check any injected RPC implementations. A terminal lookup must include a ledger number and the transaction envelope so the client can verify its hash on the selected network.

## What changes in SDK 17

- Node.js 22.12.0 or newer is required.
- XDR unions use a string `type` discriminator and property-style arms. SDK 16 uses `.switch().name` and method-style arms.
- Many byte-returning APIs now return plain `Uint8Array` values instead of Node.js `Buffer` values.
- The XDR runtime moves to `@stellar/js-xdr` 5 and changes enum, integer, optional-field, named-byte, and union behavior.
- SDK 17.0.1 restores deprecated aliases such as `toXDR()` and `fromXDR()`, but new code should prefer the `Xdr` spelling and must not assume the returned bytes are a `Buffer`.

See the upstream [SDK 17.0.0 release notes](https://github.com/stellar/js-stellar-sdk/releases/tag/v17.0.0) and [SDK 17.0.1 compatibility aliases](https://github.com/stellar/js-stellar-sdk/releases/tag/v17.0.1) for the complete migration surface.

## Migration patterns

SDK 17 code should read property-style union discriminators and arms:

```ts
if (envelope.type === "envelopeTypeTx") {
  const signatures = envelope.v1.signatures;
}
```

Treat SDK byte results as `Uint8Array`. In Node.js, wrap them explicitly when a Buffer-only encoding helper is needed:

```ts
const poolIdBytes = getLiquidityPoolId("constant_product", parameters);
const poolIdHex = Buffer.from(poolIdBytes).toString("hex");
```

Portable code should prefer `Uint8Array` operations and an environment-neutral hex/base64 encoder instead of relying on `Buffer` methods.

## Stellar Agent boundary

Direct integrations use property-style XDR unions and the `toXdr` and `fromXdr` APIs. RPC calls have per-request timeouts of 30 seconds for submission, polling, and simulation, and 15 seconds for reconciliation.

The isolated DeFi adapter uses [Blend SDK 4.0.0](https://github.com/blend-capital/blend-sdk-js/releases/tag/v4.0.0), which pins its own copy of Stellar SDK 17.4.0. The adapter exchanges operations as base64 XDR across that boundary.
