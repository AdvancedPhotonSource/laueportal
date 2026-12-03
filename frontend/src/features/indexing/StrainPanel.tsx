import { Link } from "@tanstack/react-router"

import type { StrainRunItem, StrainSummary } from "@/api"
import { ErrorState } from "@/components/ErrorState"
import { LoadingState } from "@/components/LoadingState"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formatCount } from "@/lib/format"
import { cn } from "@/lib/utils"
import { PRESSED } from "./MapToolbar"
import {
  artifactText,
  formatDegrees,
  formatStrain,
  isActiveRun,
  isReadyRun,
  stepFitOf,
  type StepStrainFit,
  type StrainJoin,
} from "./strain"
import { StrainFitDetails } from "./StrainPointCard"

const LINK_CLASS = "text-link underline-offset-4 hover:underline"

/** A read that failed, with its retry. */
export interface ReadFailure {
  error: unknown
  retry: () => void
  retrying: boolean
}

function Failure({ failure }: { failure: ReadFailure }) {
  return (
    <ErrorState
      error={failure.error}
      onRetry={failure.retry}
      retrying={failure.retrying}
    />
  )
}

/**
 * The Color Map's right panel's Strain tab: the shown run (its label, job and file's counts and
 * medians; a note while the scope hides some of its fits) and, under it, the clicked step's fit (a
 * pattern switcher when the step has several, the fit's details). Without a ready run, a line and
 * a button to the Strain tab.
 */
export function StrainSidePanel({
  runs,
  active,
  join,
  step,
  patternIndex,
  onPatternChange,
  pattern0Only,
  onLoadAllPatterns,
  onOpenStrainTab,
  runsFailure,
  mapFailure,
}: {
  /** Newest first; undefined while they load. */
  runs: readonly StrainRunItem[] | undefined
  active: StrainRunItem | null
  /** The run's fits on the map's records; null while its map loads. */
  join: StrainJoin | null
  /** The clicked step (the URL's `point`). */
  step: number | undefined
  /** The point's pattern (the URL's `pattern`): the clicked record's or the one switched to. */
  patternIndex: number | null
  onPatternChange: (pattern: number) => void
  pattern0Only: boolean
  onLoadAllPatterns: () => void
  onOpenStrainTab: () => void
  /** The runs could not be read. */
  runsFailure: ReadFailure | null
  /** The run's map could not be read. */
  mapFailure: ReadFailure | null
}) {
  if (runs === undefined)
    return runsFailure ? (
      <Failure failure={runsFailure} />
    ) : (
      <LoadingState label="Loading the strain runs" />
    )
  const summary = active && isReadyRun(active) ? active.artifact.summary : null
  if (!active || !summary) {
    const running = runs.some(isActiveRun)
    return (
      <div className="flex flex-col items-start gap-2 text-sm">
        <p className="text-muted-foreground">
          {active
            ? artifactText(active)
            : running
              ? "No finished strain run yet"
              : "No strain run yet"}
        </p>
        <Button variant="outline" size="sm" onClick={onOpenStrainTab}>
          Open Strain tab
        </Button>
      </div>
    )
  }
  const hidden =
    pattern0Only && join !== null && join.matchedFits < summary.n_fits
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono font-medium">{active.label}</span>
        {active.name && (
          <span className="max-w-48 truncate text-muted-foreground">
            {active.name}
          </span>
        )}
        <Link
          to="/jobs/$jobId"
          params={{ jobId: String(active.job.job_id) }}
          className={cn(LINK_CLASS, "ml-auto")}
        >
          Job {active.job.job_id}
        </Link>
      </div>
      <SummaryList summary={summary} />
      {hidden && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>
            {formatCount(join.matchedFits)} of {formatCount(summary.n_fits)}{" "}
            fits on the map (pattern 0 only)
          </span>
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs text-link"
            onClick={onLoadAllPatterns}
          >
            Load all patterns
          </Button>
        </p>
      )}
      <div className="border-t pt-3">
        {step === undefined ? (
          <p className="text-muted-foreground">
            Click a point on the map to inspect its strain fit.
          </p>
        ) : join === null ? (
          mapFailure ? (
            <Failure failure={mapFailure} />
          ) : (
            <LoadingState label="Loading the strain fits" />
          )
        ) : (
          <StepFits
            strainId={active.strain_id}
            label={active.label}
            step={step}
            fits={join.fitsByStep.get(step) ?? []}
            patternIndex={patternIndex}
            onPatternChange={onPatternChange}
          />
        )}
      </div>
    </div>
  )
}

/** The file's counts and medians, as facts. */
function SummaryList({ summary }: { summary: StrainSummary }) {
  const facts: [string, string][] = [
    ["Fits", formatCount(summary.n_fits)],
    ["Converged", formatCount(summary.n_converged)],
    ["Failed", formatCount(summary.n_failed)],
    ["Trim skipped", formatCount(summary.n_trim_skipped)],
    ["Median ε_vM (×10⁻³)", formatStrain(summary.median_von_mises)],
    ["Median RMS kept (°)", formatDegrees(summary.median_rms_kept_deg)],
  ]
  return (
    <dl
      aria-label="Strain summary"
      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5"
    >
      {facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right font-mono tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * A step's fits: a pattern switcher when the step has several (overlapping grains at one
 * position), the chosen fit's details: the point's pattern when the step has a fit for it, else
 * the step's first.
 */
function StepFits({
  strainId,
  label,
  step,
  fits,
  patternIndex,
  onPatternChange,
}: {
  strainId: number
  label: string
  step: number
  fits: readonly StepStrainFit[]
  patternIndex: number | null
  onPatternChange: (pattern: number) => void
}) {
  const fit = stepFitOf(fits, patternIndex)
  if (!fit) {
    return (
      <p className="text-muted-foreground">
        Step {step} has no strain fit in {label}.
      </p>
    )
  }
  return (
    <section aria-label="Strain fit" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">
          Step {step}
          {fits.length === 1 && `, pattern ${String(fit.patternIndex)}`}
        </h3>
        {fits.length > 1 && (
          <ToggleGroup
            aria-label="Pattern"
            variant="outline"
            size="sm"
            spacing={0}
            className="ml-auto"
            value={[String(fit.patternIndex)]}
            onValueChange={(value) => {
              const next = value[0]
              if (next !== undefined) onPatternChange(Number(next))
            }}
          >
            {fits.map((candidate) => (
              <ToggleGroupItem
                key={candidate.patternIndex}
                value={String(candidate.patternIndex)}
                aria-label={`Pattern ${String(candidate.patternIndex)}`}
                className={cn("h-6 min-w-7 px-2 font-mono text-xs", PRESSED)}
              >
                {candidate.patternIndex}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      </div>
      <StrainFitDetails key={fit.row} strainId={strainId} row={fit.row} />
    </section>
  )
}
