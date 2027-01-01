package main

import (
	"math"
	"testing"
)

func codexTestCall(input, cached, output float64) map[string]any {
	return map[string]any{"inputTokens": input, "cachedInputTokens": cached, "outputTokens": output}
}

func codexTestUsage(total float64, last map[string]any) map[string]any {
	return map[string]any{"total": map[string]any{"totalTokens": total}, "last": last}
}

func codexWantUSD(t *testing.T, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 1e-9 {
		t.Fatalf("cost = %v, want %v", got, want)
	}
}

func TestCodexCallCost(t *testing.T) {
	for name, c := range map[string]struct {
		model string
		call  map[string]any
		want  float64
	}{
		"cached input is charged at the cached rate and the rest at the input rate": {
			"gpt-6.2-sol", codexTestCall(100_000, 80_000, 2_000), 0.068},
		"each model is charged at its own price": {
			"gpt-6-luna", codexTestCall(100_000, 80_000, 2_000), 0.0038},
		"exactly 272,000 input tokens is still the short rate": {
			"gpt-6.2-sol", codexTestCall(272_000, 200_000, 1_000), 0.174},
		"one token more puts every token of the call on the long rate": {
			"gpt-6.2-sol", codexTestCall(272_001, 200_000, 1_000), 0.343004},
	} {
		t.Run(name, func(t *testing.T) {
			codexWantUSD(t, codexCallCost(codexPrices[c.model], c.call), c.want)
		})
	}
}

func TestCodexCostMeter(t *testing.T) {
	wantCost := func(t *testing.T, c *codexCostMeter, want float64) {
		t.Helper()
		got, ok := c.cost("main")
		if !ok {
			t.Fatal("want a cost, got none")
		}
		codexWantUSD(t, got, want)
	}

	t.Run("calls add up across the main thread and its sub-agents, each at its own model's price", func(t *testing.T) {
		c := &codexCostMeter{}
		c.setModel("main", "gpt-6.2-sol")
		c.setModel("child", "gpt-6.1-terra")
		c.record("main", codexTestUsage(102_000, codexTestCall(100_000, 80_000, 2_000)))
		c.record("child", codexTestUsage(11_000, codexTestCall(10_000, 0, 1_000)))
		c.record("main", codexTestUsage(204_000, codexTestCall(100_000, 80_000, 2_000)))
		wantCost(t, c, 0.068+0.015+0.068)
	})

	t.Run("an update that repeats the thread's total is not charged again", func(t *testing.T) {
		c := &codexCostMeter{}
		c.setModel("main", "gpt-6.2-sol")
		usage := codexTestUsage(102_000, codexTestCall(100_000, 80_000, 2_000))
		c.record("main", usage)
		c.record("main", usage)
		wantCost(t, c, 0.068)
	})

	t.Run("a sub-agent whose model is unknown or has no price is left out and the rest still counts", func(t *testing.T) {
		c := &codexCostMeter{}
		c.setModel("main", "gpt-6.2-sol")
		c.setModel("unpriced", "gpt-reserve")
		c.record("main", codexTestUsage(102_000, codexTestCall(100_000, 80_000, 2_000)))
		c.record("unpriced", codexTestUsage(11_000, codexTestCall(10_000, 0, 1_000)))
		c.record("unknown", codexTestUsage(11_000, codexTestCall(10_000, 0, 1_000)))
		wantCost(t, c, 0.068)
	})

	t.Run("a main thread whose model is unknown or has no price has no cost, even with a priced sub-agent", func(t *testing.T) {
		for _, model := range []string{"", "gpt-reserve"} {
			c := &codexCostMeter{}
			c.setModel("main", model)
			c.setModel("child", "gpt-6.1-terra")
			c.record("child", codexTestUsage(11_000, codexTestCall(10_000, 0, 1_000)))
			if got, ok := c.cost("main"); ok {
				t.Fatalf("model %q: want no cost, got %v", model, got)
			}
		}
	})
}
