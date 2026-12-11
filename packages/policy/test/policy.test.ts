import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCAL_POLICY,
  DEFAULT_MAINNET_POLICY,
  DEFAULT_TESTNET_POLICY,
  defaultPolicyForNetwork,
  evaluateDefiAquariusRequest,
  evaluateDefiBlendRequest,
  evaluateMarketLiquidityRequest,
  evaluatePaymentRequest,
  parsePolicyYaml,
  policyToYaml
} from "../src/index.js";

const destination = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

describe("policy evaluation", () => {
  it("isolates nested safety defaults between legacy policy parses", () => {
    const { defi: _defi, market: _market, x402: _x402, ...legacy } = DEFAULT_MAINNET_POLICY;
    const first = parsePolicyYaml(JSON.stringify(legacy));
    first.defi.blend.enabled = true;
    first.defi.aquarius.allowedPools.push("pool");
    first.market.liquidity.allowedActions.push("withdraw");
    first.x402.allowDomains.push("example.org");
    const second = parsePolicyYaml(JSON.stringify(legacy));
    expect(second.defi.blend).toMatchObject({ enabled: false, requireSimulation: true });
    expect(second.defi.aquarius).toMatchObject({ allowedPools: [], requireSlippageBounds: true });
    expect(second.market.liquidity).toMatchObject({ allowedActions: [], requirePriceBounds: true });
    expect(second.x402).toMatchObject({ allowDomains: [], bindPaymentToUrl: true, denyRedirectPaymentChanges: true });
    expect(second.approval.allowMainnetAgentWalletAutosign).toBe(false);
  });

  it("allows a small Testnet XLM payment", () => {
    const decision = evaluatePaymentRequest(DEFAULT_TESTNET_POLICY, {
      destination,
      amount: "1",
      asset: "XLM",
      network: "testnet"
    });
    expect(decision.status).toBe("allowed");
    expect(decision.matchedRules).toContain("policy_allowed");
  });

  it("denies payments over the hard per-transaction limit", () => {
    const decision = evaluatePaymentRequest(DEFAULT_TESTNET_POLICY, {
      destination,
      amount: "11",
      asset: "XLM",
      network: "testnet"
    });
    expect(decision.status).toBe("denied");
    expect(decision.matchedRules).toContain("amount_over_per_transaction_limit");
  });

  it("requires approval over the auto-approval threshold", () => {
    const decision = evaluatePaymentRequest(DEFAULT_TESTNET_POLICY, {
      destination,
      amount: "6",
      asset: "XLM",
      network: "testnet"
    });
    expect(decision.status).toBe("requires_approval");
    expect(decision.approval?.reason).toBe("amount_above_auto_approval_threshold");
  });

  it("keeps Mainnet approval-required by default", () => {
    const decision = evaluatePaymentRequest(DEFAULT_MAINNET_POLICY, {
      destination,
      amount: "0.01",
      asset: "XLM",
      network: "mainnet",
      agentWalletAutosign: true
    });
    expect(decision.realFunds).toBe(true);
    expect(decision.status).toBe("requires_approval");
    expect(decision.matchedRules).toContain("mainnet_requires_approval");
  });

  it("allows Mainnet agent-wallet autosign only with an explicit policy exception", () => {
    const decision = evaluatePaymentRequest(
      {
        ...DEFAULT_MAINNET_POLICY,
        approval: {
          requireForAllPayments: false,
          requireForNewRecipient: false,
          requireForNewDomain: false,
          requireAbove: "1 XLM",
          allowMainnetAgentWalletAutosign: true
        }
      },
      {
        destination,
        amount: "0.01",
        asset: "XLM",
        network: "mainnet",
        agentWalletAutosign: true
      },
      { knownRecipients: [destination] }
    );
    expect(decision.realFunds).toBe(true);
    expect(decision.status).toBe("allowed");
    expect(decision.matchedRules).toContain("mainnet_agent_wallet_autosign_policy_exception");
    expect(decision.matchedRules).not.toContain("mainnet_requires_approval");
  });

  it("fails closed when a payment request network does not match the policy network", () => {
    const decision = evaluatePaymentRequest(DEFAULT_TESTNET_POLICY, {
      destination,
      amount: "0.01",
      asset: "XLM",
      network: "mainnet"
    });
    expect(decision.network).toBe("mainnet");
    expect(decision.realFunds).toBe(true);
    expect(decision.status).toBe("denied");
    expect(decision.matchedRules).toContain("policy_network_mismatch");
    expect(decision.matchedRules).toContain("mainnet_requires_approval");
  });

  it("allows local payment evaluation under the default local policy", () => {
    const policy = defaultPolicyForNetwork("local");
    expect(policy).toMatchObject({ name: "default-local-policy", network: "local" });
    expect(policy).toEqual(DEFAULT_LOCAL_POLICY);

    const decision = evaluatePaymentRequest(policy, {
      destination,
      amount: "1",
      asset: "XLM",
      network: "local"
    });

    expect(decision.status).toBe("allowed");
    expect(decision.network).toBe("local");
    expect(decision.realFunds).toBe(false);
    expect(decision.matchedRules).not.toContain("policy_network_mismatch");
  });

  it("returns isolated default policy instances", () => {
    const mainnet = defaultPolicyForNetwork("mainnet");
    mainnet.assets.allow.push("EUR:GISSUER");
    mainnet.approval.allowMainnetAgentWalletAutosign = true;
    mainnet.defi.blend.allowedPools.push("CCHANGEDPOOL");

    const freshMainnet = defaultPolicyForNetwork("mainnet");
    expect(freshMainnet.assets.allow).toEqual(DEFAULT_MAINNET_POLICY.assets.allow);
    expect(freshMainnet.approval.allowMainnetAgentWalletAutosign).toBe(false);
    expect(freshMainnet.defi.blend.allowedPools).toEqual([]);
  });

  it("does not share local default nested policy state with Testnet", () => {
    const local = defaultPolicyForNetwork("local");
    local.x402.allowDomains.push("api.local.test");
    local.market.liquidity.allowedPools.push("local-pool");

    const testnet = defaultPolicyForNetwork("testnet");
    expect(testnet.x402.allowDomains).toEqual([]);
    expect(testnet.market.liquidity.allowedPools).toEqual(["*"]);
    expect(DEFAULT_TESTNET_POLICY.x402.allowDomains).toEqual([]);
  });

  it("fails closed when spend history is unreadable", () => {
    const decision = evaluatePaymentRequest(
      DEFAULT_TESTNET_POLICY,
      { destination, amount: "1", asset: "XLM", network: "testnet" },
      { unreadable: true }
    );
    expect(decision.status).toBe("denied");
    expect(decision.matchedRules).toContain("spend_history_unreadable");
  });

  it("denies payments that would exceed history-backed daily and monthly limits", () => {
    const daily = evaluatePaymentRequest(
      DEFAULT_TESTNET_POLICY,
      { destination, amount: "1", asset: "XLM", network: "testnet" },
      { dailyTotal: "100.0000000", monthlyTotal: "1.0000000" }
    );
    expect(daily.status).toBe("denied");
    expect(daily.matchedRules).toContain("daily_total_limit_exceeded");

    const monthly = evaluatePaymentRequest(
      DEFAULT_TESTNET_POLICY,
      { destination, amount: "1", asset: "XLM", network: "testnet" },
      { dailyTotal: "1.0000000", monthlyTotal: "1000.0000000" }
    );
    expect(monthly.status).toBe("denied");
    expect(monthly.matchedRules).toContain("monthly_total_limit_exceeded");
  });

  it("allows zero historical totals while still evaluating the requested payment amount", () => {
    const decision = evaluatePaymentRequest(
      DEFAULT_TESTNET_POLICY,
      { destination, amount: "0.0000001", asset: "XLM", network: "testnet" },
      { dailyTotal: "0.0000000", monthlyTotal: "0.0000000" }
    );
    expect(decision.status).toBe("allowed");
  });

  it("requires approval for new recipients and domains when history lacks prior receipts", () => {
    const policy = {
      ...DEFAULT_TESTNET_POLICY,
      approval: {
        ...DEFAULT_TESTNET_POLICY.approval,
        requireForNewRecipient: true,
        requireForNewDomain: true
      },
      x402: {
        ...DEFAULT_TESTNET_POLICY.x402,
        enabled: true,
        allowDomains: ["api.example.test"]
      }
    };
    const decision = evaluatePaymentRequest(
      policy,
      {
        destination,
        amount: "1",
        asset: "XLM",
        network: "testnet",
        domain: "api.example.test"
      },
      { knownRecipients: [], knownDomains: [] }
    );
    expect(decision.status).toBe("requires_approval");
    expect(decision.matchedRules).toContain("new_recipient_requires_approval");
    expect(decision.matchedRules).toContain("new_domain_requires_approval");
  });

  it("allows domain-bound x402 requests only when enabled and under price limit", () => {
    const policy = {
      ...DEFAULT_TESTNET_POLICY,
      x402: {
        ...DEFAULT_TESTNET_POLICY.x402,
        enabled: true,
        allowDomains: ["127.0.0.1:3000"],
        maxPricePerRequest: "0.01 XLM"
      }
    };
    expect(
      evaluatePaymentRequest(policy, {
        destination,
        amount: "0.001",
        asset: "XLM",
        network: "testnet",
        domain: "127.0.0.1:3000",
        url: "http://127.0.0.1:3000/paid-report"
      }).status
    ).toBe("allowed");
    expect(
      evaluatePaymentRequest(policy, {
        destination,
        amount: "0.02",
        asset: "XLM",
        network: "testnet",
        domain: "127.0.0.1:3000",
        url: "http://127.0.0.1:3000/paid-report"
      }).matchedRules
    ).toContain("x402_price_over_limit");
  });

  it("round-trips default policy YAML", () => {
    expect(parsePolicyYaml(policyToYaml(DEFAULT_TESTNET_POLICY)).name).toBe("default-testnet-policy");
  });

  it("allows default Testnet Blend supply-collateral preflight but denies borrow by default", () => {
    const allowed = evaluateDefiBlendRequest(DEFAULT_TESTNET_POLICY, {
      network: "testnet",
      pool: "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF",
      requestTypes: ["supply_collateral"],
      protocolExposureValue: "1",
      healthFactorAfter: null
    });
    expect(allowed.status).toBe("allowed");
    expect(allowed.matchedRules).toContain("defi_blend_request_types_allowed");

    const denied = evaluateDefiBlendRequest(DEFAULT_TESTNET_POLICY, {
      network: "testnet",
      pool: "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF",
      requestTypes: ["borrow"],
      borrowValue: "1",
      protocolExposureValue: "1",
      healthFactorAfter: 2
    });
    expect(denied.status).toBe("denied");
    expect(denied.matchedRules).toContain("defi_blend_request_type_not_allowed");
    expect(denied.matchedRules).toContain("defi_blend_borrow_over_limit");
  });

  it("enforces Blend allowed pools, exposure, and health factor", () => {
    const policy = {
      ...DEFAULT_TESTNET_POLICY,
      defi: {
        blend: {
          ...DEFAULT_TESTNET_POLICY.defi.blend,
          allowedPools: ["CALLOWEDPOOL"],
          maxProtocolExposureValue: "10",
          minimumHealthFactor: 1.5
        }
      }
    };
    const decision = evaluateDefiBlendRequest(policy, {
      network: "testnet",
      pool: "CDENIEDPOOL",
      requestTypes: ["supply_collateral"],
      protocolExposureValue: "11",
      healthFactorAfter: 1.2
    });
    expect(decision.status).toBe("denied");
    expect(decision.matchedRules).toContain("defi_blend_pool_not_allowed");
    expect(decision.matchedRules).toContain("defi_blend_exposure_over_limit");
    expect(decision.matchedRules).toContain("defi_blend_health_factor_too_low");
  });

  it("keeps Mainnet Blend disabled and approval-gated by default", () => {
    const decision = evaluateDefiBlendRequest(DEFAULT_MAINNET_POLICY, {
      network: "mainnet",
      pool: "CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD",
      requestTypes: ["supply_collateral"],
      protocolExposureValue: "1",
      healthFactorAfter: 3
    });
    expect(decision.realFunds).toBe(true);
    expect(decision.status).toBe("denied");
    expect(decision.matchedRules).toContain("defi_blend_disabled");
    expect(decision.matchedRules).toContain("defi_blend_mainnet_requires_approval");
  });

  it("allows default Testnet Aquarius preflight only with slippage bounds", () => {
    const allowed = evaluateDefiAquariusRequest(DEFAULT_TESTNET_POLICY, {
      network: "testnet",
      pool: "CPOOL",
      assets: ["XLM", "AQUA"],
      action: "swap",
      nominalExposure: "1",
      slippageBoundsProvided: true
    });
    expect(allowed.status).toBe("allowed");
    expect(allowed.matchedRules).toContain("defi_aquarius_action_allowed");
    expect(allowed.matchedRules).toContain("policy_allowed");

    const denied = evaluateDefiAquariusRequest(DEFAULT_TESTNET_POLICY, {
      network: "testnet",
      pool: "CPOOL",
      assets: ["XLM", "AQUA"],
      action: "swap",
      nominalExposure: "1",
      slippageBoundsProvided: false
    });
    expect(denied.status).toBe("denied");
    expect(denied.matchedRules).toContain("defi_aquarius_slippage_bounds_required");

    const omitted = evaluateDefiAquariusRequest(DEFAULT_TESTNET_POLICY, {
      network: "testnet",
      pool: "CPOOL",
      assets: ["XLM", "AQUA"],
      action: "swap",
      nominalExposure: "1"
    });
    expect(omitted.status).toBe("denied");
    expect(omitted.matchedRules).toContain("defi_aquarius_slippage_bounds_required");
  });

  it("allows Aquarius assets when any identifier in each asset group is allowed", () => {
    const policy = {
      ...DEFAULT_TESTNET_POLICY,
      defi: {
        ...DEFAULT_TESTNET_POLICY.defi,
        aquarius: {
          ...DEFAULT_TESTNET_POLICY.defi.aquarius,
          allowedAssets: ["XLM", "AQUA"]
        }
      }
    };
    const decision = evaluateDefiAquariusRequest(policy, {
      network: "testnet",
      pool: "CPOOL",
      assets: [
        "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
        "CDNVQW44C3HALYNVQ4SOBXY5EWYTGVYXX6JPESOLQDABJI5FC5LTRRUE"
      ],
      assetGroups: [
        ["native", "XLM", "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"],
        ["AQUA:GISSUER", "CDNVQW44C3HALYNVQ4SOBXY5EWYTGVYXX6JPESOLQDABJI5FC5LTRRUE"]
      ],
      action: "swap",
      nominalExposure: "1",
      slippageBoundsProvided: true
    });
    expect(decision.status).toBe("allowed");
    expect(decision.matchedRules).toContain("defi_aquarius_assets_allowed");
  });

  it("enforces Aquarius allowed pools, assets, actions, and exposure", () => {
    const policy = {
      ...DEFAULT_TESTNET_POLICY,
      defi: {
        ...DEFAULT_TESTNET_POLICY.defi,
        aquarius: {
          ...DEFAULT_TESTNET_POLICY.defi.aquarius,
          allowedPools: ["CALLOWEDPOOL"],
          allowedAssets: ["XLM"],
          allowedActions: ["withdraw" as const],
          maxNominalExposure: "10"
        }
      }
    };
    const decision = evaluateDefiAquariusRequest(policy, {
      network: "testnet",
      pool: "CDENIEDPOOL",
      assets: ["XLM", "AQUA"],
      action: "deposit",
      nominalExposure: "11",
      slippageBoundsProvided: true
    });
    expect(decision.status).toBe("denied");
    expect(decision.matchedRules).toContain("defi_aquarius_pool_not_allowed");
    expect(decision.matchedRules).toContain("defi_aquarius_asset_not_allowed");
    expect(decision.matchedRules).toContain("defi_aquarius_action_not_allowed");
    expect(decision.matchedRules).toContain("defi_aquarius_exposure_over_limit");
  });

  it("keeps Mainnet Aquarius disabled and approval-gated by default", () => {
    const decision = evaluateDefiAquariusRequest(DEFAULT_MAINNET_POLICY, {
      network: "mainnet",
      pool: "CPOOL",
      assets: ["XLM", "AQUA"],
      action: "deposit",
      nominalExposure: "1",
      slippageBoundsProvided: true
    });
    expect(decision.realFunds).toBe(true);
    expect(decision.status).toBe("denied");
    expect(decision.matchedRules).toContain("defi_aquarius_disabled");
    expect(decision.matchedRules).toContain("defi_aquarius_mainnet_requires_approval");
  });

  it("allows default Testnet core liquidity deposits and withdrawals within policy", () => {
    const deposit = evaluateMarketLiquidityRequest(DEFAULT_TESTNET_POLICY, {
      network: "testnet",
      pool: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      assets: ["XLM", "USDC:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"],
      action: "deposit",
      exposureValue: "10",
      priceBoundsProvided: true
    });
    expect(deposit.status).toBe("allowed");
    expect(deposit.matchedRules).toContain("market_liquidity_assets_allowed");
    expect(deposit.matchedRules).toContain("market_liquidity_action_allowed");

    const withdraw = evaluateMarketLiquidityRequest(DEFAULT_TESTNET_POLICY, {
      network: "testnet",
      pool: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      assets: ["XLM", "USDC:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"],
      action: "withdraw",
      exposureValue: "0"
    });
    expect(withdraw.status).toBe("allowed");
  });

  it("enforces liquidity pool, asset, action, exposure, and price-bound policy", () => {
    const policy = {
      ...DEFAULT_TESTNET_POLICY,
      market: {
        liquidity: {
          ...DEFAULT_TESTNET_POLICY.market.liquidity,
          allowedPools: ["allowed-pool"],
          allowedAssets: ["XLM"],
          allowedActions: ["withdraw" as const],
          maxPoolExposureValue: "5",
          requirePriceBounds: true
        }
      }
    };
    const decision = evaluateMarketLiquidityRequest(policy, {
      network: "testnet",
      pool: "denied-pool",
      assets: ["XLM", "EUR:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"],
      action: "deposit",
      exposureValue: "6",
      priceBoundsProvided: false
    });
    expect(decision.status).toBe("denied");
    expect(decision.matchedRules).toContain("market_liquidity_pool_not_allowed");
    expect(decision.matchedRules).toContain("market_liquidity_asset_not_allowed");
    expect(decision.matchedRules).toContain("market_liquidity_action_not_allowed");
    expect(decision.matchedRules).toContain("market_liquidity_exposure_over_limit");
    expect(decision.matchedRules).toContain("market_liquidity_price_bounds_required");
  });

  it("keeps Mainnet liquidity disabled and approval-gated by default", () => {
    const decision = evaluateMarketLiquidityRequest(DEFAULT_MAINNET_POLICY, {
      network: "mainnet",
      pool: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      assets: ["XLM", "USDC:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"],
      action: "deposit",
      exposureValue: "1",
      priceBoundsProvided: true
    });
    expect(decision.realFunds).toBe(true);
    expect(decision.status).toBe("denied");
    expect(decision.matchedRules).toContain("market_liquidity_disabled");
    expect(decision.matchedRules).toContain("market_liquidity_mainnet_requires_approval");
  });
});
