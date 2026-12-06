#!/usr/bin/env node
// Evaluates selective prediction risk-coverage curves, exact Clopper-Pearson false-approval bounds,
// multi-model Fleiss kappa and Krippendorff nominal alpha, and Unicode code-point verbatim provenance
// across the frozen synthetic prior-authorization evaluation sets or a user-supplied JSON file.
// Usage:
//   node scripts/eval-abstention.mjs [--alpha 0.05] [--delta 0.05] [--json] [--check]
//   node scripts/eval-abstention.mjs --input path/to/eval-payload.json [--alpha 0.05] [--delta 0.05] [--json]

import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  calibrateAbstentionThreshold,
  clopperPearsonUpperBound,
  computeAURC,
  computeRiskCoverageCurve,
  fleissKappa,
  krippendorffAlphaNominal,
  summarizeSelectivePrediction,
  verifyVerbatimSpan,
} from "../services/abstention/selectiveAbstention.mjs"

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const CRITERIA_IDS = ["adult", "diagnosis", "lab", "prior", "dose"]
const HOLDOUT_V2_MODELS = [
  "claude-opus-5.5",
  "gemini-3.8-flash",
  "gpt-6.1-sol",
  "grok-4.7",
]

function parseCliArgs(argv) {
  const opts = {
    alpha: 0.05,
    delta: 0.05,
    input: null,
    json: false,
    check: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--json") opts.json = true
    else if (arg === "--check") opts.check = true
    else if (arg === "--help" || arg === "-h") opts.help = true
    else if (arg === "--alpha" && argv[i + 1]) {
      opts.alpha = Number(argv[i + 1])
      i += 1
    } else if (arg === "--delta" && argv[i + 1]) {
      opts.delta = Number(argv[i + 1])
      i += 1
    } else if (arg === "--input" && argv[i + 1]) {
      opts.input = argv[i + 1]
      i += 1
    }
  }
  return opts
}

function loadJsonlMap(filePath) {
  const lines = readFileSync(filePath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
  const map = new Map()
  for (const line of lines) {
    const parsed = JSON.parse(line)
    map.set(parsed.packet_id, parsed.labels)
  }
  return map
}

export function evaluateHoldoutV2Corpus(options = {}) {
  const alpha = options.alpha ?? 0.05
  const delta = options.delta ?? 0.05
  const holdoutDir = resolve(ROOT_DIR, "eval/holdout-v2")
  const aggregate = JSON.parse(
    readFileSync(resolve(ROOT_DIR, "eval/portfolio-aggregate.json"), "utf8"),
  )

  const goldFiles = readdirSync(resolve(holdoutDir, "gold"))
    .filter((f) => f.endsWith(".json"))
    .sort()

  const modelRelabels = Object.fromEntries(
    HOLDOUT_V2_MODELS.map((name) => [
      name,
      loadJsonlMap(resolve(holdoutDir, "relabels", `${name}.jsonl`)),
    ]),
  )

  const allRatings = []
  const ratingsByCriterion = Object.fromEntries(
    CRITERIA_IDS.map((c) => [c, []]),
  )
  const selectiveItems = []
  const calibrationItems = []

  for (const file of goldFiles) {
    const gold = JSON.parse(
      readFileSync(resolve(holdoutDir, "gold", file), "utf8"),
    )
    const packetId = gold.packet_id
    const storedResult = JSON.parse(
      readFileSync(resolve(holdoutDir, "results", `${packetId}.json`), "utf8"),
    )

    const pageConfs = (storedResult.ocr?.coverage?.pages ?? [])
      .map((p) => p.meanConfidence)
      .filter((v) => typeof v === "number")
    const meanOcrFraction =
      pageConfs.length > 0
        ? pageConfs.reduce((acc, v) => acc + v, 0) / (pageConfs.length * 100)
        : 0.9

    const goldByCrit = Object.fromEntries(
      gold.criterion_evidence.map((c) => [c.criterion_id, c.status]),
    )
    const readerByCrit = Object.fromEntries(
      (storedResult.criteria ?? []).map((c) => [c.criterion_id, c.status]),
    )

    for (const crit of CRITERIA_IDS) {
      const votes = HOLDOUT_V2_MODELS.map(
        (m) => modelRelabels[m].get(packetId)?.[crit]?.status ?? "needs_review",
      )
      allRatings.push(votes)
      ratingsByCriterion[crit].push(votes)

      const voteCounts = new Map()
      for (const v of votes) {
        voteCounts.set(v, (voteCounts.get(v) ?? 0) + 1)
      }
      let modeStatus = votes[0]
      let modeVotes = 0
      for (const [status, count] of voteCounts.entries()) {
        if (count > modeVotes) {
          modeStatus = status
          modeVotes = count
        }
      }

      const readerStatus = readerByCrit[crit] ?? "needs_review"
      const goldStatus = goldByCrit[crit]
      const voteMargin = modeVotes / votes.length
      const readerBonus =
        readerStatus === modeStatus
          ? 0.12
          : readerStatus === "needs_review"
            ? 0.04
            : -0.12
      const nonAbstainBonus = modeStatus === "needs_review" ? -0.25 : 0.08
      const confidence = Number(
        Math.max(
          0.01,
          Math.min(
            0.99,
            0.55 * voteMargin +
              0.25 * meanOcrFraction +
              readerBonus +
              nonAbstainBonus,
          ),
        ).toFixed(6),
      )

      selectiveItems.push({
        confidence,
        predicted: modeStatus,
        gold: goldStatus,
      })

      calibrationItems.push({
        confidence,
        predicted: modeStatus,
        gold: goldStatus,
        falseApproval:
          modeStatus === "evidence_found" && goldStatus !== "evidence_found",
      })
    }
  }

  const overallFleiss = fleissKappa(allRatings)
  const overallKrippendorff = krippendorffAlphaNominal(allRatings)
  const reliabilityByCriterion = Object.fromEntries(
    CRITERIA_IDS.map((crit) => [
      crit,
      {
        items: ratingsByCriterion[crit].length,
        fleissKappa: Number(fleissKappa(ratingsByCriterion[crit]).toFixed(6)),
        krippendorffAlpha: Number(
          krippendorffAlphaNominal(ratingsByCriterion[crit]).toFixed(6),
        ),
      },
    ]),
  )

  const selectiveSummary = summarizeSelectivePrediction(selectiveItems)
  const calibrationSelective = calibrateAbstentionThreshold(calibrationItems, {
    alpha,
    delta,
    riskBasis: "selective",
  })
  const calibrationOverall = calibrateAbstentionThreshold(calibrationItems, {
    alpha,
    delta,
    riskBasis: "overall",
  })

  const designEAuto = aggregate.bench.routing.autoDecided
  const designESilent = aggregate.bench.routing.silent
  const designEUpperBound = clopperPearsonUpperBound(
    designESilent,
    designEAuto,
    delta,
  )

  // Provenance spot audit on holdout2-01 stored redacted text (page 1 vs page 2 conflicting OCR dose)
  const sampleResult = JSON.parse(
    readFileSync(resolve(holdoutDir, "results/holdout2-01.json"), "utf8"),
  )
  const sampleText = sampleResult.privacy.text
  const sampleCodePoints = Array.from(sampleText)
  const joinedStr = sampleCodePoints.join("")
  const p1Phrase = "Sig requested: 0.5 mg subQ q7d"
  const p2Phrase = "Start semaglutide 6.5 mg subQ q7d"
  const p1CharIdx = joinedStr.indexOf(p1Phrase)
  const p2CharIdx = joinedStr.indexOf(p2Phrase)
  const p1Start = Array.from(joinedStr.slice(0, p1CharIdx)).length
  const p1End = p1Start + Array.from(p1Phrase).length
  const p2Start = Array.from(joinedStr.slice(0, p2CharIdx)).length
  const p2End = p2Start + Array.from(p2Phrase).length

  const provenanceAudit = verifyVerbatimSpan({
    pageText: sampleText,
    start: p1Start,
    end: p1End,
    quote: p1Phrase,
    pageNumber: 1,
    peerSpans: [
      {
        pageNumber: 2,
        pageText: sampleText,
        start: p2Start,
        end: p2End,
        quote: p2Phrase,
      },
    ],
  })

  return {
    dataset: "holdout-v2",
    packets: goldFiles.length,
    criteriaEvaluated: selectiveItems.length,
    parameters: { alpha, delta },
    interAnnotatorReliability: {
      raters: HOLDOUT_V2_MODELS,
      fleissKappa: Number(overallFleiss.toFixed(6)),
      krippendorffAlphaNominal: Number(overallKrippendorff.toFixed(6)),
      byCriterion: reliabilityByCriterion,
    },
    selectivePrediction: {
      fullCoverageRisk: Number(selectiveSummary.fullCoverageRisk.toFixed(6)),
      aurcStep: Number(selectiveSummary.aurcStep.toFixed(6)),
      aurcTrapezoidal: Number(selectiveSummary.aurcTrapezoidal.toFixed(6)),
      oracleAurc: Number(selectiveSummary.oracleAurc.toFixed(6)),
      excessAurc: Number(selectiveSummary.excessAurc.toFixed(6)),
    },
    safetyCalibration: {
      designERouting: {
        autoDecided: designEAuto,
        silentErrors: designESilent,
        clopperPearsonUpperBound: Number(designEUpperBound.toFixed(6)),
      },
      selectiveFalseApprovalCalibration: {
        feasible: calibrationSelective.feasible,
        abstainAll: calibrationSelective.abstainAll,
        threshold: calibrationSelective.feasible
          ? calibrationSelective.threshold
          : null,
        coverage: Number(calibrationSelective.coverage.toFixed(6)),
        acceptedCount: calibrationSelective.acceptedCount,
        falseApprovals: calibrationSelective.falseApprovals,
        upperBound: Number(calibrationSelective.upperBound.toFixed(6)),
      },
      overallFalseApprovalCalibration: {
        feasible: calibrationOverall.feasible,
        abstainAll: calibrationOverall.abstainAll,
        threshold: calibrationOverall.feasible
          ? calibrationOverall.threshold
          : null,
        coverage: Number(calibrationOverall.coverage.toFixed(6)),
        acceptedCount: calibrationOverall.acceptedCount,
        falseApprovals: calibrationOverall.falseApprovals,
        upperBound: Number(calibrationOverall.upperBound.toFixed(6)),
      },
    },
    provenanceContradictionSample: {
      packetId: "holdout2-01",
      valid: provenanceAudit.valid,
      exactMatch: provenanceAudit.exactMatch,
      hasDoseContradiction: provenanceAudit.hasDoseContradiction,
      auditFlags: provenanceAudit.auditFlags,
      contradictions: provenanceAudit.contradictions,
    },
  }
}

export function evaluateCustomPayload(payload, options = {}) {
  const alpha = options.alpha ?? 0.05
  const delta = options.delta ?? 0.05
  const out = { parameters: { alpha, delta } }

  if (Array.isArray(payload.items) && payload.items.length > 0) {
    const curve = computeRiskCoverageCurve(payload.items)
    out.selectivePrediction = {
      points: curve.length,
      fullCoverageRisk: curve[curve.length - 1].selectiveRisk,
      aurcStep: computeAURC(curve, { method: "step" }),
      aurcTrapezoidal: computeAURC(curve, {
        method: "trapezoidal",
        anchorZero: true,
      }),
    }
    const cal = calibrateAbstentionThreshold(payload.items, { alpha, delta })
    out.safetyCalibration = {
      feasible: cal.feasible,
      abstainAll: cal.abstainAll,
      threshold: cal.feasible ? cal.threshold : null,
      coverage: cal.coverage,
      acceptedCount: cal.acceptedCount,
      falseApprovals: cal.falseApprovals,
      upperBound: cal.upperBound,
    }
  }

  if (Array.isArray(payload.ratings) && payload.ratings.length > 0) {
    out.interAnnotatorReliability = {
      krippendorffAlphaNominal: krippendorffAlphaNominal(payload.ratings),
    }
    const completeRows = payload.ratings.every(
      (r) =>
        Array.isArray(r) &&
        r.length === payload.ratings[0].length &&
        r.every((v) => v !== null && v !== undefined),
    )
    if (completeRows) {
      out.interAnnotatorReliability.fleissKappa = fleissKappa(payload.ratings)
    }
  }

  if (Array.isArray(payload.spans) && payload.spans.length > 0) {
    out.provenance = payload.spans.map((s) => verifyVerbatimSpan(s))
  }

  return out
}

function formatReport(report) {
  const lines = [
    "Clinical Evidence Map · Selective Abstention and Provenance Evaluation",
    `Dataset: ${report.dataset} (${report.packets} packets, ${report.criteriaEvaluated} criteria) · alpha=${report.parameters.alpha} · delta=${report.parameters.delta}`,
    "",
    "1. Multi-Model Inter-Annotator Reliability (4 blind model families)",
    `   Overall Fleiss kappa: ${report.interAnnotatorReliability.fleissKappa.toFixed(4)}`,
    `   Overall Krippendorff nominal alpha: ${report.interAnnotatorReliability.krippendorffAlphaNominal.toFixed(4)}`,
  ]
  for (const [crit, stats] of Object.entries(
    report.interAnnotatorReliability.byCriterion,
  )) {
    lines.push(
      `   Criterion ${crit.padEnd(10, " ")} Fleiss kappa=${stats.fleissKappa.toFixed(4)} · Krippendorff alpha=${stats.krippendorffAlpha.toFixed(4)}`,
    )
  }
  lines.push(
    "",
    "2. Selective Prediction Risk-Coverage Curve (Geifman and El-Yaniv)",
    `   Full-coverage risk: ${(report.selectivePrediction.fullCoverageRisk * 100).toFixed(2)}%`,
    `   AURC (step): ${report.selectivePrediction.aurcStep.toFixed(4)} · AURC (trapezoidal): ${report.selectivePrediction.aurcTrapezoidal.toFixed(4)}`,
    `   Oracle AURC: ${report.selectivePrediction.oracleAurc.toFixed(4)} · Excess AURC: ${report.selectivePrediction.excessAurc.toFixed(4)}`,
    "",
    "3. Exact Clopper-Pearson False-Approval Safety Calibration",
    `   Design E (${report.safetyCalibration.designERouting.silentErrors}/${report.safetyCalibration.designERouting.autoDecided} silent errors): one-sided ${(1 - report.parameters.delta) * 100}% upper bound = ${(report.safetyCalibration.designERouting.clopperPearsonUpperBound * 100).toFixed(2)}%`,
    `   Calibrated selective threshold: ${report.safetyCalibration.selectiveFalseApprovalCalibration.feasible ? `tau*=${report.safetyCalibration.selectiveFalseApprovalCalibration.threshold} at ${(report.safetyCalibration.selectiveFalseApprovalCalibration.coverage * 100).toFixed(1)}% coverage (upper bound ${(report.safetyCalibration.selectiveFalseApprovalCalibration.upperBound * 100).toFixed(2)}%)` : "abstain-all (sample cannot certify target alpha)"}`,
    "",
    "4. Verbatim Code-Point Provenance and Cross-Page Dose Contradiction Check",
    `   Sample ${report.provenanceContradictionSample.packetId}: valid=${report.provenanceContradictionSample.valid} · exactMatch=${report.provenanceContradictionSample.exactMatch} · doseContradiction=${report.provenanceContradictionSample.hasDoseContradiction} (${report.provenanceContradictionSample.auditFlags.join(", ")})`,
  )
  return `${lines.join("\n")}\n`
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const args = parseCliArgs(process.argv.slice(2))
  if (args.help) {
    process.stdout.write(
      [
        "Usage: node scripts/eval-abstention.mjs [options]",
        "  --alpha <number>   Target false-approval risk upper bound (default 0.05)",
        "  --delta <number>   One-sided significance failure level (default 0.05)",
        "  --input <path>     Evaluate custom JSON file with items, ratings, or spans",
        "  --json             Emit structured JSON output",
        "  --check            Verify deterministic invariants and exit",
      ].join("\n") + "\n",
    )
    process.exit(0)
  }

  if (args.input) {
    const rawPayload = JSON.parse(readFileSync(resolve(args.input), "utf8"))
    const customReport = evaluateCustomPayload(rawPayload, args)
    process.stdout.write(`${JSON.stringify(customReport, null, 2)}\n`)
    process.exit(0)
  }

  const report = evaluateHoldoutV2Corpus(args)
  if (args.check) {
    assert.equal(report.packets, 24)
    assert.equal(report.criteriaEvaluated, 120)
    assert.ok(report.interAnnotatorReliability.fleissKappa > 0.8)
    assert.ok(report.interAnnotatorReliability.krippendorffAlphaNominal > 0.8)
    assert.ok(
      report.selectivePrediction.aurcStep <
        report.selectivePrediction.fullCoverageRisk,
    )
    assert.ok(
      report.safetyCalibration.designERouting.clopperPearsonUpperBound < 0.05,
    )
    assert.equal(report.provenanceContradictionSample.valid, true)
    assert.equal(
      report.provenanceContradictionSample.hasDoseContradiction,
      true,
    )
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    process.stdout.write(formatReport(report))
  }
}
