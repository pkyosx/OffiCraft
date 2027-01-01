package main

// codexPrice is USD per 1M tokens.
type codexPrice struct{ input, cachedInput, output float64 }

// OpenAI's Standard list prices: https://developers.openai.com/api/docs/pricing,
// read 2027-01-01. A model missing here has no estimate; never guess a price for
// it from a similar name.
var codexPrices = map[string]codexPrice{
	"gpt-6.3-astra": {8, 0.40, 40},
	"gpt-6.2-astra": {8, 0.40, 40},
	"gpt-6-astra":   {10, 1, 50},
	"gpt-6.2-sol":   {2, 0.10, 10},
	"gpt-6.1-sol":   {2, 0.10, 10},
	"gpt-6-sol":     {2, 0.20, 10},
	"gpt-6.1-terra": {1, 0.05, 5},
	"gpt-6-luna":    {0.10, 0.01, 0.50},
	"gpt-5.6-sol":   {5, 0.50, 30},
	"gpt-5.6-terra": {2, 0.20, 12},
	"gpt-5.6-luna":  {0.20, 0.02, 1.20},
}

// A call whose input, cached part included, exceeds this is charged the long
// rates on all of its tokens.
const codexLongContextTokens = 272_000

// codexCallCost prices one model call. inputTokens includes the cached part, and
// outputTokens the reasoning part.
func codexCallCost(price codexPrice, call map[string]any) float64 {
	input := jsonNumber(call["inputTokens"])
	cached := jsonNumber(call["cachedInputTokens"])
	output := jsonNumber(call["outputTokens"])
	if input > codexLongContextTokens {
		price = codexPrice{price.input * 2, price.cachedInput * 2, price.output * 1.5}
	}
	return ((input-cached)*price.input + cached*price.cachedInput + output*price.output) / 1e6
}

// codexCostMeter adds up a session's calls across its threads. The station reads
// a figure lower than the last one as a new session, so it only ever grows.
type codexCostMeter struct {
	threadModels map[string]string
	threadTotals map[string]float64
	usd          float64
}

func (c *codexCostMeter) setModel(threadID, model string) {
	if threadID == "" || model == "" {
		return
	}
	if c.threadModels == nil {
		c.threadModels = map[string]string{}
	}
	c.threadModels[threadID] = model
}

// record takes one thread/tokenUsage/updated. Its "last" is charged only when
// the thread's cumulative total moved: a compaction repeats the update without a
// new call. A thread whose model is unknown or unpriced is left out.
func (c *codexCostMeter) record(threadID string, usage map[string]any) {
	total, _ := usage["total"].(map[string]any)
	last, _ := usage["last"].(map[string]any)
	tokens := jsonNumber(total["totalTokens"])
	if tokens == c.threadTotals[threadID] {
		return
	}
	if c.threadTotals == nil {
		c.threadTotals = map[string]float64{}
	}
	c.threadTotals[threadID] = tokens
	if price, ok := codexPrices[c.threadModels[threadID]]; ok {
		c.usd += codexCallCost(price, last)
	}
}

// cost answers false while the main thread's model has no price: the sub-agents'
// share alone would read as the member's whole spend.
func (c *codexCostMeter) cost(mainThreadID string) (float64, bool) {
	_, ok := codexPrices[c.threadModels[mainThreadID]]
	return c.usd, ok
}
