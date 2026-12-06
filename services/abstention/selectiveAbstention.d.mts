export interface SelectiveItem {
  confidence: number
  correct?: boolean
  loss?: number
  predicted?: string
  gold?: string
}

export interface RiskCoveragePoint {
  rank: number
  acceptedCount: number
  coverage: number
  threshold: number
  selectiveRisk: number
  cumulativeLoss: number
}

export interface AurcOptions {
  method?: "step" | "trapezoidal"
  anchorZero?: boolean
}

export interface SelectiveSummary {
  n: number
  fullCoverageRisk: number
  aurcStep: number
  aurcTrapezoidal: number
  oracleAurc: number
  excessAurc: number
  curve: RiskCoveragePoint[]
}

export interface CalibrationItem {
  confidence: number
  falseApproval?: boolean
  correct?: boolean
  predicted?: string
  gold?: string
}

export interface CalibrationCandidate {
  threshold: number
  acceptedCount: number
  totalCount: number
  coverage: number
  falseApprovals: number
  empiricalRisk: number
  upperBound: number
  certified: boolean
}

export interface CalibrationOptions {
  alpha?: number
  delta?: number
  riskBasis?: "selective" | "overall"
  errorType?: "false_approval" | "any_error"
  bonferroni?: boolean
}

export interface CalibrationResult {
  feasible: boolean
  abstainAll: boolean
  threshold: number
  coverage: number
  acceptedCount: number
  totalCount: number
  falseApprovals: number
  empiricalRisk: number
  upperBound: number
  alpha: number
  delta: number
  effectiveDelta: number
  riskBasis: "selective" | "overall"
  candidates: CalibrationCandidate[]
}

export type NominalCategory = string | number | boolean

export interface FleissCountsInput {
  counts: number[][]
}

export interface KrippendorffObserversInput {
  observers: Array<Array<NominalCategory | null | undefined>>
}

export interface PeerSpanInput {
  pageNumber?: number
  pageText?: string
  start?: number
  end?: number
  quote?: string
  text?: string
}

export interface VerbatimVerifyOptions {
  pageText: string
  start: number
  end: number
  quote?: string
  claimedText?: string
  pageNumber?: number
  peerSpans?: PeerSpanInput[]
  allowWhitespaceNormalization?: boolean
}

export interface DoseMention {
  drug: string
  rawValue: number
  rawUnit: string
  dimension: string
  canonicalValue: number
  display: string
}

export interface DoseContradiction {
  drug: string
  primaryPage: number
  primaryDose: string
  peerPage: number
  peerDose: string
}

export interface VerbatimVerifyResult {
  valid: boolean
  exactMatch: boolean
  whitespaceNormalized: boolean
  hasDoseContradiction: boolean
  needsReview: boolean
  reason: string
  extractedText: string | null
  codePointLength: number
  auditFlags: string[]
  contradictions: DoseContradiction[]
}

export function regularizedIncompleteBeta(
  x: number,
  a: number,
  b: number,
): number
export function computeRiskCoverageCurve(
  items: SelectiveItem[],
): RiskCoveragePoint[]
export function computeAURC(
  itemsOrCurve: SelectiveItem[] | RiskCoveragePoint[],
  options?: AurcOptions,
): number
export function summarizeSelectivePrediction(
  items: SelectiveItem[],
): SelectiveSummary
export function clopperPearsonUpperBound(
  failures: number,
  trials: number,
  delta?: number,
): number
export function calibrateAbstentionThreshold(
  items: CalibrationItem[],
  options?: CalibrationOptions,
): CalibrationResult
export function fleissKappa(
  input: NominalCategory[][] | FleissCountsInput,
): number
export function krippendorffAlphaNominal(
  input:
    | Array<Array<NominalCategory | null | undefined>>
    | KrippendorffObserversInput,
): number
export function extractNumericDoses(text: string): DoseMention[]
export function verifyVerbatimSpan(
  options: VerbatimVerifyOptions,
): VerbatimVerifyResult
export function verifyVerbatimSpan(
  pageText: string,
  span: {
    start: number
    end: number
    text?: string
    quote?: string
    pageNumber?: number
  },
  options?: {
    peerSpans?: PeerSpanInput[]
    allowWhitespaceNormalization?: boolean
    pageNumber?: number
  },
): VerbatimVerifyResult
export function verifyVerbatimSpan(
  pageText: string,
  quote: string,
  start: number,
  end: number,
  options?: {
    peerSpans?: PeerSpanInput[]
    allowWhitespaceNormalization?: boolean
    pageNumber?: number
  },
): VerbatimVerifyResult
