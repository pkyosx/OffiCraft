package main

// The spelling of a comparison side is judged in shared/diffaddr.go; this file
// only words the station's refusal of it.

import "shared"

func parseDiffSide(raw string) (shared.DiffSide, string) {
	side, refusal := shared.ParseDiffSide(raw)
	if refusal == nil {
		return side, ""
	}
	switch refusal.Fault {
	case shared.DiffSideBlank:
		return side, "a comparison side must name a stored attachment id (att-…) or a document (doc:<kind>/<key>/<at>/<field>)"
	case shared.DiffSideNotAddress:
		return side, "'" + raw + "' is neither a stored attachment id (att- plus 12 hex digits) nor a document address (doc:<kind>/<key>/<at>/<field>)"
	case shared.DiffSideSegmentCount:
		return side, "'" + raw + "' is not a document address — it is doc:<kind>/<key>/<at>/<field>, where <at> is current, seed or a revision id"
	case shared.DiffSidePartEmpty:
		return side, "'" + raw + "' leaves its " + refusal.Part + " empty"
	case shared.DiffSidePartUnusable:
		return side, "'" + raw + "' has a " + refusal.Part + " that is not a usable address segment: '" + refusal.Value + "'"
	default:
		return side, "'" + raw + "' has an <at> of '" + refusal.Value + "' — it must be " +
			shared.DiffAtCurrent + ", " + shared.DiffAtSeed + ", or a revision id from list_document_history"
	}
}
