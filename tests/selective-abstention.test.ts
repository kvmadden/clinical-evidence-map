import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  calibrateAbstentionThreshold,
  clopperPearsonUpperBound,
  computeAURC,
  computeRiskCoverageCurve,
  extractNumericDoses,
  fleissKappa,
  krippendorffAlphaNominal,
  regularizedIncompleteBeta,
  summarizeSelectivePrediction,
  verifyVerbatimSpan,
} from "../services/abstention/selectiveAbstention.mjs"

function binomialCdf(k: number, n: number, p: number): number {
  let sum = 0
  let coeff = 1
  for (let j = 0; j <= k; j += 1) {
    if (j > 0) {
      coeff = (coeff * (n - j + 1)) / j
    }
    sum += coeff * Math.pow(p, j) * Math.pow(1 - p, n - j)
  }
  return sum
}

test("selective risk curve matches exact Geifman and El-Yaniv empirical selective risks across ranks", () => {
  const items = [
    { confidence: 0.98, correct: true },
    { confidence: 0.91, correct: true },
    { confidence: 0.82, correct: false },
    { confidence: 0.74, correct: true },
    { confidence: 0.45, correct: false },
  ]
  const curve = computeRiskCoverageCurve(items)
  assert.equal(curve.length, 5)
  assert.deepEqual(
    curve.map((p) => p.coverage),
    [0.2, 0.4, 0.6, 0.8, 1.0],
  )
  const expectedRisks = [0, 0, 1 / 3, 0.25, 0.4]
  for (let i = 0; i < expectedRisks.length; i += 1) {
    assert.ok(Math.abs(curve[i].selectiveRisk - expectedRisks[i]) < 1e-15)
  }
})

test("computeAURC matches exact step Riemann mean on both items and precomputed curves", () => {
  const items = [
    { confidence: 0.98, correct: true },
    { confidence: 0.91, correct: true },
    { confidence: 0.82, correct: false },
    { confidence: 0.74, correct: true },
    { confidence: 0.45, correct: false },
  ]
  const curve = computeRiskCoverageCurve(items)
  const expectedStepAurc = (0 + 0 + 1 / 3 + 0.25 + 0.4) / 5
  assert.ok(
    Math.abs(computeAURC(items, { method: "step" }) - expectedStepAurc) < 1e-15,
  )
  assert.ok(
    Math.abs(computeAURC(curve, { method: "step" }) - expectedStepAurc) < 1e-15,
  )
})

test("computeAURC matches exact trapezoidal integral across coverage intervals", () => {
  const items = [
    { confidence: 0.98, correct: true },
    { confidence: 0.91, correct: true },
    { confidence: 0.82, correct: false },
    { confidence: 0.74, correct: true },
    { confidence: 0.45, correct: false },
  ]
  const curve = computeRiskCoverageCurve(items)
  const expectedTrap =
    0.2 * (0 + 1 / 6 + 0.5 * (1 / 3 + 0.25) + 0.5 * (0.25 + 0.4))
  assert.ok(
    Math.abs(computeAURC(curve, { method: "trapezoidal" }) - expectedTrap) <
      1e-15,
  )
})

test("summarizeSelectivePrediction computes oracle AURC and positive excess AURC when errors outrank hits", () => {
  const suboptimal = [
    { confidence: 0.95, correct: false },
    { confidence: 0.85, correct: true },
    { confidence: 0.65, correct: true },
  ]
  const optimal = [
    { confidence: 0.95, correct: true },
    { confidence: 0.85, correct: true },
    { confidence: 0.65, correct: false },
  ]
  const subSummary = summarizeSelectivePrediction(suboptimal)
  const optSummary = summarizeSelectivePrediction(optimal)
  assert.ok(subSummary.excessAurc > 0)
  assert.ok(Math.abs(optSummary.excessAurc) < 1e-15)
  assert.ok(Math.abs(subSummary.oracleAurc - optSummary.aurcStep) < 1e-15)
})

test("computeRiskCoverageCurve is permutation-invariant across tied confidence groups", () => {
  const orderA = [
    { confidence: 0.8, correct: true },
    { confidence: 0.8, correct: false },
    { confidence: 0.8, correct: true },
    { confidence: 0.5, correct: false },
    { confidence: 0.5, correct: true },
  ]
  const orderB = [orderA[1], orderA[3], orderA[0], orderA[4], orderA[2]]
  assert.deepEqual(
    computeRiskCoverageCurve(orderA),
    computeRiskCoverageCurve(orderB),
  )
  assert.equal(computeAURC(orderA), computeAURC(orderB))
})

test("constant uninformative confidence scores yield flat selective risk equal to overall error rate", () => {
  const constantScorer = [
    { confidence: 0.5, correct: true },
    { confidence: 0.5, correct: false },
    { confidence: 0.5, correct: true },
    { confidence: 0.5, correct: false },
  ]
  const constCurve = computeRiskCoverageCurve(constantScorer)
  for (const pt of constCurve) {
    assert.ok(Math.abs(pt.selectiveRisk - 0.5) < 1e-15)
  }
  assert.ok(
    Math.abs(computeAURC(constantScorer, { method: "step" }) - 0.5) < 1e-15,
  )
  assert.ok(
    Math.abs(
      computeAURC(constantScorer, { method: "trapezoidal", anchorZero: true }) -
        0.5,
    ) < 1e-15,
  )
})

test("computeAURC supports predicted vs gold labels, custom losses, and zero or unit extremes", () => {
  assert.equal(
    computeAURC([
      { confidence: 0.9, predicted: "evidence_found", gold: "evidence_found" },
      { confidence: 0.4, predicted: "missing", gold: "missing" },
    ]),
    0,
  )
  assert.equal(
    computeAURC([
      { confidence: 0.9, loss: 1 },
      { confidence: 0.4, loss: 1 },
    ]),
    1,
  )
})

test("computeRiskCoverageCurve and computeAURC reject empty, NaN, and unsorted inputs", () => {
  assert.throws(() => computeRiskCoverageCurve([]), RangeError)
  assert.throws(
    () => computeRiskCoverageCurve([{ confidence: Number.NaN, correct: true }]),
    RangeError,
  )
  assert.throws(
    () =>
      computeAURC([
        {
          rank: 1,
          acceptedCount: 1,
          coverage: 0.8,
          threshold: 0.5,
          selectiveRisk: 0.1,
          cumulativeLoss: 0.1,
        },
        {
          rank: 2,
          acceptedCount: 2,
          coverage: 0.4,
          threshold: 0.2,
          selectiveRisk: 0.2,
          cumulativeLoss: 0.4,
        },
      ]),
    RangeError,
  )
})

test("clopperPearsonUpperBound matches exact zero-failure Rule-of-Three formula 1 - delta^(1/n)", () => {
  assert.equal(clopperPearsonUpperBound(0, 0, 0.05), 1)
  assert.equal(clopperPearsonUpperBound(5, 5, 0.05), 1)
  assert.ok(Math.abs(clopperPearsonUpperBound(0, 1, 0.05) - 0.95) < 1e-15)

  // Design E held-out benchmark: 0 silent errors across 73 auto-decisions at 95% confidence
  const designEBound = clopperPearsonUpperBound(0, 73, 0.05)
  assert.ok(Math.abs(designEBound - (1 - Math.pow(0.05, 1 / 73))) < 1e-15)
  assert.ok(designEBound < 0.0403 && designEBound > 0.0402)
})

test("clopperPearsonUpperBound matches closed-form algebraic roots at n=2 k=1 and symmetric Beta(2, 2)", () => {
  // For n = 2, k = 1: (1 - p)^2 + 2p(1 - p) = 1 - p^2 = delta => p = sqrt(1 - delta)
  assert.ok(
    Math.abs(clopperPearsonUpperBound(1, 2, 0.05) - Math.sqrt(0.95)) < 1e-14,
  )
  // For n = 3, k = 1, delta = 0.5: median of Beta(2, 2) is exactly 0.5
  assert.ok(Math.abs(clopperPearsonUpperBound(1, 3, 0.5) - 0.5) < 1e-14)
})

test("clopperPearsonUpperBound satisfies exact binomial tail probability delta across interior grid", () => {
  for (const [k, n, delta] of [
    [1, 20, 0.05],
    [2, 50, 0.05],
    [3, 120, 0.01],
    [7, 80, 0.1],
  ] as const) {
    const pUpper = clopperPearsonUpperBound(k, n, delta)
    const tail = binomialCdf(k, n, pUpper)
    assert.ok(
      Math.abs(tail - delta) < 1e-12,
      `Expected tail ${delta}, got ${tail}`,
    )
    assert.ok(tail <= delta + 1e-15)
  }
})

test("clopperPearsonUpperBound obeys strict monotonicity in failures, trials, and delta and rejects bad arguments", () => {
  assert.ok(
    clopperPearsonUpperBound(1, 60, 0.05) <
      clopperPearsonUpperBound(2, 60, 0.05),
  )
  assert.ok(
    clopperPearsonUpperBound(1, 100, 0.05) <
      clopperPearsonUpperBound(1, 60, 0.05),
  )
  assert.ok(
    clopperPearsonUpperBound(1, 60, 0.05) <
      clopperPearsonUpperBound(1, 60, 0.01),
  )

  assert.throws(() => clopperPearsonUpperBound(-1, 10, 0.05), RangeError)
  assert.throws(() => clopperPearsonUpperBound(11, 10, 0.05), RangeError)
  assert.throws(() => clopperPearsonUpperBound(0, 10, 0), RangeError)
  assert.throws(() => regularizedIncompleteBeta(1.2, 1, 1), RangeError)
})

test("calibrateAbstentionThreshold solves exact minimum confidence threshold tau* for prior-auth false approvals", () => {
  const items = []
  for (let i = 0; i < 80; i += 1) {
    const conf = Number((0.99 - i * 0.01).toFixed(2))
    const falseApproval = i >= 62 && (i - 62) % 3 === 0
    items.push({ confidence: conf, falseApproval })
  }

  const cal = calibrateAbstentionThreshold(items, { alpha: 0.05, delta: 0.05 })
  assert.equal(cal.feasible, true)
  assert.equal(cal.abstainAll, false)
  assert.equal(cal.threshold, 0.38)
  assert.equal(cal.acceptedCount, 62)
  assert.equal(cal.falseApprovals, 0)
  assert.ok(cal.upperBound <= 0.05)
})

test("calibrateAbstentionThreshold fails closed to abstainAll when sample size cannot certify alpha", () => {
  const smallSet = Array.from({ length: 12 }, (_, idx) => ({
    confidence: 0.95 - idx * 0.02,
    falseApproval: false,
  }))
  const underpowered = calibrateAbstentionThreshold(smallSet, {
    alpha: 0.05,
    delta: 0.05,
    riskBasis: "selective",
  })
  assert.equal(underpowered.feasible, false)
  assert.equal(underpowered.abstainAll, true)
  assert.equal(underpowered.threshold, Number.POSITIVE_INFINITY)
  assert.equal(underpowered.coverage, 0)
})

test("calibrateAbstentionThreshold supports overall system riskBasis and Bonferroni simultaneous correction", () => {
  const items = Array.from({ length: 80 }, (_, i) => ({
    confidence: Number((0.99 - i * 0.01).toFixed(2)),
    predicted: i >= 62 && i % 2 === 0 ? "evidence_found" : "needs_review",
    gold: i >= 62 && i % 2 === 0 ? "missing" : "needs_review",
  }))
  const overallCal = calibrateAbstentionThreshold(items, {
    alpha: 0.1,
    delta: 0.05,
    riskBasis: "overall",
  })
  const bonferroniCal = calibrateAbstentionThreshold(items, {
    alpha: 0.1,
    delta: 0.05,
    riskBasis: "overall",
    bonferroni: true,
  })
  assert.equal(overallCal.feasible, true)
  assert.equal(bonferroniCal.feasible, true)
  assert.ok(bonferroniCal.threshold >= overallCal.threshold)
  assert.ok(bonferroniCal.effectiveDelta < overallCal.effectiveDelta)
})

test("fleissKappa reproduces Fleiss (1971) Table 1 published multi-rater benchmark", () => {
  const fleiss1971Table1 = {
    counts: [
      [0, 0, 0, 0, 14],
      [0, 2, 6, 4, 2],
      [0, 0, 3, 5, 6],
      [0, 3, 9, 2, 0],
      [2, 2, 8, 1, 1],
      [7, 7, 0, 0, 0],
      [3, 2, 6, 3, 0],
      [2, 5, 3, 2, 2],
      [6, 5, 2, 1, 0],
      [0, 2, 2, 3, 7],
    ],
  }
  const kappaTable1 = fleissKappa(fleiss1971Table1)
  assert.ok(Math.abs(kappaTable1 - 0.20993070442195522) < 1e-12)
})

test("krippendorffAlphaNominal reproduces Krippendorff (2011) 12-unit missing-data nominal example", () => {
  const observers = [
    [1, 2, 3, 3, 2, 1, 4, 1, 2, null, null, null],
    [1, 2, 3, 3, 2, 2, 4, 1, 2, 5, null, 3],
    [null, 3, 3, 3, 2, 3, 4, 2, 2, 5, 1, null],
    [1, 3, 3, 3, 2, 4, 4, 1, 2, 5, 1, null],
  ]
  const alphaFromObservers = krippendorffAlphaNominal({ observers })
  const units = observers[0].map((_, u) => observers.map((obs) => obs[u]))
  const alphaFromUnits = krippendorffAlphaNominal(units)
  assert.ok(Math.abs(alphaFromObservers - 441 / 610) < 1e-14)
  assert.equal(alphaFromObservers, alphaFromUnits)
})

test("fleissKappa and krippendorffAlphaNominal satisfy exact finite-sample algebraic identity on balanced panels", () => {
  const panel = [
    ["evidence_found", "evidence_found", "evidence_found", "evidence_found"],
    ["evidence_found", "needs_review", "evidence_found", "evidence_found"],
    ["missing", "missing", "needs_review", "missing"],
    ["needs_review", "needs_review", "needs_review", "needs_review"],
    ["evidence_found", "missing", "needs_review", "evidence_found"],
    ["missing", "missing", "missing", "missing"],
  ]
  const N = panel.length
  const n = panel[0].length
  const kVal = fleissKappa(panel)
  const aVal = krippendorffAlphaNominal(panel)
  assert.ok(Math.abs((1 - aVal) * (N * n) - (1 - kVal) * (N * n - 1)) < 1e-14)
})

test("fleissKappa and krippendorffAlphaNominal handle unanimity, single-category degeneracy, and disagreement", () => {
  const unanimous = [
    ["evidence_found", "evidence_found", "evidence_found"],
    ["missing", "missing", "missing"],
  ]
  assert.equal(fleissKappa(unanimous), 1)
  assert.equal(krippendorffAlphaNominal(unanimous), 1)

  const singleCategory = [
    ["evidence_found", "evidence_found"],
    ["evidence_found", "evidence_found"],
  ]
  assert.equal(fleissKappa(singleCategory), 1)
  assert.equal(krippendorffAlphaNominal(singleCategory), 1)

  const disagreed = [
    ["evidence_found", "missing"],
    ["missing", "evidence_found"],
  ]
  assert.equal(fleissKappa(disagreed), -1)
  assert.ok(krippendorffAlphaNominal(disagreed) < 0)

  assert.throws(
    () => fleissKappa([["evidence_found", null as unknown as string]]),
    RangeError,
  )
  assert.throws(() => krippendorffAlphaNominal([[1], [null, 2]]), RangeError)
})

test("verifyVerbatimSpan validates true Unicode code-point offsets after non-BMP astral characters", () => {
  const astralPrefix = `${String.fromCodePoint(0x1d54f)} marker: `
  const targetQuote = "semaglutide 0.5 mg weekly"
  const page1 = `${astralPrefix}${targetQuote} requested on form.`
  const cpStart = Array.from(astralPrefix).length
  const cpEnd = cpStart + Array.from(targetQuote).length

  assert.notEqual(page1.slice(cpStart, cpEnd), targetQuote)
  const exactRes = verifyVerbatimSpan({
    pageText: page1,
    start: cpStart,
    end: cpEnd,
    quote: targetQuote,
    pageNumber: 1,
  })
  assert.equal(exactRes.valid, true)
  assert.equal(exactRes.exactMatch, true)
  assert.equal(exactRes.whitespaceNormalized, false)
  assert.equal(exactRes.needsReview, false)
  assert.deepEqual(exactRes.auditFlags, [])
})

test("verifyVerbatimSpan records whitespace_normalized audit flag on OCR line wraps and NBSP", () => {
  const wrappedPage =
    "Prior therapy:\nmetformin 1000\u00A0mg\n  twice daily for 16 weeks."
  const wrapStart = Array.from("Prior therapy:\n").length
  const wrapEnd =
    wrapStart + Array.from("metformin 1000\u00A0mg\n  twice daily").length
  const normRes = verifyVerbatimSpan({
    pageText: wrappedPage,
    start: wrapStart,
    end: wrapEnd,
    quote: "metformin 1000 mg twice daily",
  })
  assert.equal(normRes.valid, true)
  assert.equal(normRes.exactMatch, false)
  assert.equal(normRes.whitespaceNormalized, true)
  assert.equal(normRes.needsReview, true)
  assert.deepEqual(normRes.auditFlags, ["whitespace_normalized"])

  const strictDisabled = verifyVerbatimSpan({
    pageText: wrappedPage,
    start: wrapStart,
    end: wrapEnd,
    quote: "metformin 1000 mg twice daily",
    allowWhitespaceNormalization: false,
  })
  assert.equal(strictDisabled.valid, false)
  assert.equal(strictDisabled.reason, "span_mismatch")
})

test("verifyVerbatimSpan flags conflicting_numeric_dose when two pages cite different numeric strengths", () => {
  const page1 = "PA Form: semaglutide 0.5 mg weekly requested."
  const p1Phrase = "semaglutide 0.5 mg weekly"
  const p1Start = page1.indexOf(p1Phrase)
  const page2Conflict = "Medication list: semaglutide 1 mg weekly pending."
  const p2Phrase = "semaglutide 1 mg weekly"
  const p2Start = page2Conflict.indexOf(p2Phrase)

  const conflictRes = verifyVerbatimSpan({
    pageText: page1,
    start: p1Start,
    end: p1Start + p1Phrase.length,
    quote: p1Phrase,
    pageNumber: 1,
    peerSpans: [
      {
        pageNumber: 2,
        pageText: page2Conflict,
        start: p2Start,
        end: p2Start + p2Phrase.length,
        quote: p2Phrase,
      },
    ],
  })
  assert.equal(conflictRes.valid, true)
  assert.equal(conflictRes.hasDoseContradiction, true)
  assert.equal(conflictRes.needsReview, true)
  assert.ok(conflictRes.auditFlags.includes("conflicting_numeric_dose"))
  assert.deepEqual(conflictRes.contradictions, [
    {
      drug: "semaglutide",
      primaryPage: 1,
      primaryDose: "0.5 mg",
      peerPage: 2,
      peerDose: "1 mg",
    },
  ])
})

test("verifyVerbatimSpan treats unit-equivalent doses (500 mcg vs 0.5 mg, 1 g vs 1000 mg) as consistent", () => {
  const page1 = "Form: semaglutide 0.5 mg weekly."
  const p1Phrase = "semaglutide 0.5 mg weekly"
  const p1Start = page1.indexOf(p1Phrase)
  const page2Equiv = "Chart note: semaglutide 500 mcg weekly."
  const p2EqPhrase = "semaglutide 500 mcg weekly"
  const p2EqStart = page2Equiv.indexOf(p2EqPhrase)

  const equivRes = verifyVerbatimSpan(
    page1,
    {
      start: p1Start,
      end: p1Start + p1Phrase.length,
      text: p1Phrase,
      pageNumber: 1,
    },
    {
      peerSpans: [
        {
          pageNumber: 2,
          pageText: page2Equiv,
          start: p2EqStart,
          end: p2EqStart + p2EqPhrase.length,
          quote: p2EqPhrase,
        },
      ],
    },
  )
  assert.equal(equivRes.valid, true)
  assert.equal(equivRes.hasDoseContradiction, false)
  assert.deepEqual(equivRes.contradictions, [])
  assert.equal(
    extractNumericDoses("metformin 1 g daily")[0].canonicalValue,
    1000,
  )
})

test("verifyVerbatimSpan distinguishes distinct medications across pages without false contradiction", () => {
  const page1 = "Requested: semaglutide 0.5 mg weekly."
  const phrase = "semaglutide 0.5 mg weekly"
  const start = page1.indexOf(phrase)
  const otherDrugRes = verifyVerbatimSpan(
    page1,
    phrase,
    start,
    start + phrase.length,
    {
      peerSpans: [{ pageNumber: 2, quote: "metformin 1000 mg twice daily" }],
    },
  )
  assert.equal(otherDrugRes.valid, true)
  assert.equal(otherDrugRes.hasDoseContradiction, false)
})

test("verifyVerbatimSpan rejects out-of-bounds, negative, symbol-only, and invalid peer spans", () => {
  const page1 = "Requested: semaglutide 0.5 mg weekly."
  const phrase = "semaglutide 0.5 mg weekly"
  const start = page1.indexOf(phrase)
  assert.equal(verifyVerbatimSpan(page1, phrase, -1, 5).valid, false)
  assert.equal(verifyVerbatimSpan(page1, phrase, 0, 9999).valid, false)
  assert.equal(verifyVerbatimSpan("   ---   ", "---", 3, 6).valid, false)

  const badPeer = verifyVerbatimSpan(
    page1,
    phrase,
    start,
    start + phrase.length,
    {
      peerSpans: [
        {
          pageNumber: 2,
          pageText: "short",
          start: 0,
          end: 50,
          quote: "mismatch",
        },
      ],
    },
  )
  assert.equal(badPeer.valid, true)
  assert.equal(badPeer.needsReview, true)
  assert.ok(badPeer.auditFlags.includes("invalid_peer_span"))
})

test("eval-abstention CLI reproduces holdout-v2 4-model reliability, Design E bound, and dose conflict", () => {
  const cliPath = resolve("scripts/eval-abstention.mjs")
  const rawJson = execFileSync(
    process.execPath,
    [cliPath, "--check", "--json"],
    {
      encoding: "utf8",
    },
  )
  const parsed = JSON.parse(rawJson)
  assert.equal(parsed.dataset, "holdout-v2")
  assert.equal(parsed.packets, 24)
  assert.equal(parsed.criteriaEvaluated, 120)
  assert.ok(parsed.interAnnotatorReliability.fleissKappa > 0.95)
  assert.ok(
    parsed.safetyCalibration.designERouting.clopperPearsonUpperBound < 0.041,
  )
  assert.equal(parsed.provenanceContradictionSample.hasDoseContradiction, true)
})

test("eval-abstention CLI evaluates custom JSON calibration, rater, and provenance payloads", () => {
  const cliPath = resolve("scripts/eval-abstention.mjs")
  const tempDir = mkdtempSync(join(tmpdir(), "cem-abstention-"))
  try {
    const payloadPath = join(tempDir, "custom.json")
    writeFileSync(
      payloadPath,
      JSON.stringify({
        items: Array.from({ length: 65 }, (_, i) => ({
          confidence: 0.99 - i * 0.01,
          falseApproval: false,
          correct: true,
        })),
        ratings: [
          ["evidence_found", "evidence_found", "evidence_found"],
          ["missing", "missing", "needs_review"],
        ],
        spans: [
          {
            pageText: "Requested dose: atorvastatin 40 mg daily.",
            start: 16,
            end: 34,
            quote: "atorvastatin 40 mg",
          },
        ],
      }),
    )
    const customOut = JSON.parse(
      execFileSync(process.execPath, [cliPath, "--input", payloadPath], {
        encoding: "utf8",
      }),
    )
    assert.equal(customOut.selectivePrediction.aurcStep, 0)
    assert.equal(customOut.safetyCalibration.feasible, true)
    assert.equal(customOut.provenance[0].valid, true)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test("new selective abstention files and README contain zero em dashes and zero prose semicolons", () => {
  for (const relPath of [
    "services/abstention/selectiveAbstention.mjs",
    "services/abstention/selectiveAbstention.d.mts",
    "scripts/eval-abstention.mjs",
  ]) {
    const content = readFileSync(resolve(relPath), "utf8")
    assert.equal(
      /\u2014/.test(content),
      false,
      `${relPath} contains an em dash`,
    )
    const commentLines = content
      .split("\n")
      .filter((line) => line.trim().startsWith("//"))
    for (const cLine of commentLines) {
      assert.equal(
        cLine.includes(";"),
        false,
        `${relPath} comment contains semicolon: ${cLine}`,
      )
    }
  }

  const readmeProse = readFileSync(resolve("README.md"), "utf8")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`]*`/g, "")
    .replace(/https?:\/\/[^\s)]+/g, "")
  assert.equal(
    /\u2014/.test(readmeProse),
    false,
    "README.md contains an em dash",
  )
  assert.equal(
    readmeProse.includes(";"),
    false,
    "README.md prose contains a semicolon",
  )
})
