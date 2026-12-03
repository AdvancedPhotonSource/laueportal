import { keepPreviousData, useQuery } from "@tanstack/react-query"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react"
import { useEffect, useId, useMemo, useState, type ReactNode } from "react"

import {
  ApiError,
  getValidateStrainRunUrl,
  useCreateStrainRun,
  useRefineStrainPattern,
  validateStrainRun,
  type IndexingResultsSummary,
  type ProblemItem,
} from "@/api"
import { ErrorState } from "@/components/ErrorState"
import { LoadingState } from "@/components/LoadingState"
import { PathField } from "@/components/PathPicker"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { newKey } from "@/features/program-form"
import { describeError } from "@/lib/errors"
import { formatCount } from "@/lib/format"
import { subheading, surface } from "@/lib/styles"
import { cn } from "@/lib/utils"
import { InlineSelect, PRESSED } from "./MapToolbar"
import {
  canRunStrain,
  COORDINATES,
  DEFAULT_STRAIN_FORM,
  FIT_PARAMETERS,
  issueText,
  PATTERN_CHOICES,
  strainRequest,
  toggleFitMask,
  type StrainFormValues,
} from "./strain"
import { StrainPointCard, StrainPointDetails } from "./StrainPointCard"

/** How long the form waits after a change before it is checked again. */
export const VALIDATE_DELAY_MS = 500

const COORDINATE_LABELS = {
  beamline: "Beamline",
  crystal: "Crystal",
  sample: "Sample",
} as const
const PATTERN_LABELS = { best: "Best", all: "All" } as const

/** The form's values after a pause in typing (the check is not sent per keystroke). */
function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value)
    }, delay)
    return () => {
      clearTimeout(timer)
    }
  }, [value, delay])
  return settled
}

/**
 * The new strain run's form (`strain/v1`): its values, checked by `…/strain-runs/validate` after
 * each pause (the patterns it would fit, its errors and warnings); Refine 1, one pattern refined now
 * with these values (its fit shown beside the form, nothing stored); and Run Strain, which creates
 * the run with one `Idempotency-Key` per submission and hands its ID to `onCreated`.
 */
export function StrainForm({
  indexingId,
  summary,
  step,
  onCreated,
  onClose,
}: {
  indexingId: number
  summary: IndexingResultsSummary
  /** The step Refine 1 starts at: the selected point, else the results' default. */
  step: number | undefined
  onCreated: (strainId: number) => void
  /** Closes the form (none while the indexing run has no strain run). */
  onClose?: () => void
}) {
  const id = useId()
  const [values, setValues] = useState<StrainFormValues>(DEFAULT_STRAIN_FORM)
  const [overrides, setOverrides] = useState(false)
  // A refused submission's issues, shown until the values change.
  const [refused, setRefused] = useState<ProblemItem[] | null>(null)
  const change = (patch: Partial<StrainFormValues>) => {
    setRefused(null)
    setValues((current) => ({ ...current, ...patch }))
  }

  const body = useMemo(() => strainRequest(values), [values])
  const checked = useSettled(body, VALIDATE_DELAY_MS)
  const validation = useQuery({
    queryKey: [getValidateStrainRunUrl(indexingId), checked],
    queryFn: ({ signal }) => validateStrainRun(indexingId, checked, { signal }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  })
  const report = validation.data
  const checking = checked !== body || validation.isFetching

  const [key, setKey] = useState(newKey)
  const create = useCreateStrainRun({
    request: { headers: { "Idempotency-Key": key } },
  })
  const submit = () => {
    setRefused(null)
    create.mutate(
      { indexingId, data: body },
      {
        onSuccess: (created) => {
          setKey(newKey())
          onCreated(created.run.id)
        },
        onError: (error) => {
          if (error instanceof ApiError && error.status === 422) {
            setRefused(error.problem?.errors ?? [])
          }
        },
      }
    )
  }
  const failure =
    create.error &&
    !(create.error instanceof ApiError && create.error.status === 422)
      ? describeError(create.error)
      : null

  const errors =
    refused?.filter((issue) => issue.severity !== "warning") ??
    report?.errors ??
    []
  const canRun = canRunStrain({
    creating: create.isPending,
    checking,
    checkedCurrent: checked === body,
    placeholder: validation.isPlaceholderData,
    paused: validation.fetchStatus === "paused",
    checkSucceeded: validation.status === "success",
    valid: report?.valid,
    errors: errors.length,
  })
  const warnings =
    refused?.filter((issue) => issue.severity === "warning") ??
    report?.warnings ??
    []

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
      <Card size="sm" role="region" aria-label="New strain run">
        <CardHeader className="flex items-center gap-2 py-1.5">
          <CardTitle>
            <h2>New Strain</h2>
          </CardTitle>
          {onClose && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="ml-auto"
              aria-label="Close the form"
              onClick={onClose}
            >
              <XIcon aria-hidden />
            </Button>
          )}
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-2.5"
            onSubmit={(event) => {
              event.preventDefault()
              if (canRun) submit()
            }}
          >
            <TextControl
              id={`${id}-label`}
              label="Label"
              value={values.label}
              onChange={(label) => {
                change({ label })
              }}
            />
            <Row label="Coordinates">
              <InlineSelect
                label="Coordinates"
                value={values.coordinates}
                options={COORDINATES.map((value) => ({
                  value,
                  label: COORDINATE_LABELS[value],
                }))}
                onChange={(coordinates) => {
                  change({ coordinates })
                }}
                className="w-full"
              />
            </Row>
            <Row label="Patterns">
              <InlineSelect
                label="Patterns"
                value={values.patterns}
                options={PATTERN_CHOICES.map((value) => ({
                  value,
                  label: PATTERN_LABELS[value],
                }))}
                onChange={(patterns) => {
                  change({ patterns })
                }}
                className="w-full"
              />
            </Row>
            <TextControl
              id={`${id}-cutoff`}
              label="Residual cutoff (°)"
              value={values.maxResidual}
              placeholder="none"
              inputMode="decimal"
              title="Reflections whose residual exceeds this are left out of the reported fit; blank keeps every reflection"
              onChange={(maxResidual) => {
                change({ maxResidual })
              }}
            />
            <TextControl
              id={`${id}-min`}
              label="Min reflections"
              value={values.minReflections}
              inputMode="numeric"
              title="The fewest reflections the cutoff may leave; with fewer, the fit keeps all of them"
              onChange={(minReflections) => {
                change({ minReflections })
              }}
            />
            <Row label="Fit mask">
              <ToggleGroup
                aria-label="Fit mask"
                variant="outline"
                size="sm"
                spacing={0}
                multiple
                value={FIT_PARAMETERS.filter(
                  (_, index) => values.fitMask[index] === "1"
                )}
                title="The fitted cell parameters: at least one, and at least one of a, b, c held"
                onValueChange={(next) => {
                  // One toggle changes at a time: the parameter in one list and not the other.
                  const index = FIT_PARAMETERS.findIndex(
                    (name, i) =>
                      next.includes(name) !== (values.fitMask[i] === "1")
                  )
                  if (index >= 0)
                    change({ fitMask: toggleFitMask(values.fitMask, index) })
                }}
              >
                {FIT_PARAMETERS.map((name) => (
                  <ToggleGroupItem
                    key={name}
                    value={name}
                    aria-label={name}
                    className={cn("h-7 w-8 px-0 font-mono", PRESSED)}
                  >
                    {name}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Row>
            <button
              type="button"
              aria-expanded={overrides}
              className={cn(
                subheading,
                "flex items-center gap-1 self-start py-1"
              )}
              onClick={() => {
                setOverrides((open) => !open)
              }}
            >
              {overrides ? (
                <ChevronDownIcon aria-hidden className="size-3.5" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-3.5" />
              )}
              Overrides
            </button>
            {overrides && (
              <div className="flex flex-col gap-2.5">
                <TextControl
                  id={`${id}-cell`}
                  label="Reference cell"
                  value={values.referenceCell}
                  placeholder="a, b, c (nm), α, β, γ (°)"
                  title="The unstrained cell instead of the crystal file's"
                  onChange={(referenceCell) => {
                    change({ referenceCell })
                  }}
                />
                <Row label="Geometry file">
                  <PathField
                    id={`${id}-geometry`}
                    mode="file"
                    dialogTitle="Choose the geometry file"
                    value={values.geometryPath}
                    placeholder="the results' geometry"
                    onChange={(geometryPath) => {
                      change({ geometryPath })
                    }}
                  />
                </Row>
                <Row label="Crystal file">
                  <PathField
                    id={`${id}-crystal`}
                    mode="file"
                    dialogTitle="Choose the crystal file"
                    value={values.crystalPath}
                    placeholder="the indexing run's"
                    onChange={(crystalPath) => {
                      change({ crystalPath })
                    }}
                  />
                </Row>
              </div>
            )}
            <ValidationLines
              checking={checking}
              failed={validation.error !== null && !report}
              estimated={report?.estimated_fits ?? null}
              errors={errors}
              warnings={warnings}
            />
            {failure && (
              <p role="alert" className="text-sm text-destructive">
                {failure.detail
                  ? `${failure.title}: ${failure.detail}`
                  : failure.title}
              </p>
            )}
            <div className="flex justify-end">
              <Button type="submit" disabled={!canRun}>
                Run Strain
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
      <RefineOne
        indexingId={indexingId}
        values={values}
        step={step ?? summary.default_step ?? summary.steps[0] ?? 0}
      />
    </div>
  )
}

/** A form row: its label in a column wide enough for the longest ("Residual cutoff (°)"), then its control. */
function Row({
  label,
  htmlFor,
  title,
  children,
}: {
  label: string
  htmlFor?: string
  title?: string
  children: ReactNode
}) {
  return (
    <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-2 text-sm">
      {htmlFor ? (
        <label
          htmlFor={htmlFor}
          className="text-muted-foreground"
          title={title}
        >
          {label}
        </label>
      ) : (
        <span className="text-muted-foreground" title={title}>
          {label}
        </span>
      )}
      {children}
    </div>
  )
}

function TextControl({
  id,
  label,
  value,
  onChange,
  placeholder,
  title,
  inputMode,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  title?: string
  inputMode?: "decimal" | "numeric"
}) {
  return (
    <Row label={label} htmlFor={id} title={title}>
      <Input
        id={id}
        value={value}
        placeholder={placeholder}
        inputMode={inputMode}
        className="h-7"
        onChange={(event) => {
          onChange(event.target.value)
        }}
      />
    </Row>
  )
}

/** The last check: the fits a run would make, then its errors and warnings. */
function ValidationLines({
  checking,
  failed,
  estimated,
  errors,
  warnings,
}: {
  checking: boolean
  failed: boolean
  estimated: number | null
  errors: readonly ProblemItem[]
  warnings: readonly ProblemItem[]
}) {
  return (
    <section aria-label="Validation" className="flex flex-col gap-1 text-sm">
      <p role="status" className="text-muted-foreground">
        {failed ? (
          <span className="text-destructive">Validation unavailable</span>
        ) : checking ? (
          "Checking…"
        ) : estimated === null ? (
          "Fits —"
        ) : (
          <>
            Fits{" "}
            <span className="font-mono text-foreground tabular-nums">
              {formatCount(estimated)}
            </span>
          </>
        )}
      </p>
      {errors.length + warnings.length > 0 && (
        <ul className="flex flex-col gap-1">
          {errors.map((issue, index) => (
            <IssueLine key={`e${String(index)}`} kind="error">
              {issueText(issue)}
            </IssueLine>
          ))}
          {warnings.map((issue, index) => (
            <IssueLine key={`w${String(index)}`} kind="warning">
              {issueText(issue)}
            </IssueLine>
          ))}
        </ul>
      )}
    </section>
  )
}

function IssueLine({
  kind,
  children,
}: {
  kind: "error" | "warning"
  children: ReactNode
}) {
  const Icon = kind === "error" ? CircleAlertIcon : TriangleAlertIcon
  return (
    <li className="flex items-start gap-1.5">
      <Icon
        aria-label={kind === "error" ? "Error" : "Warning"}
        className={cn(
          "mt-0.5 size-3.5 shrink-0",
          kind === "error" ? "text-destructive" : "text-warning"
        )}
      />
      <span>{children}</span>
    </li>
  )
}

const INDEX = /^\d+$/

/**
 * Refine 1: the step and pattern to refine (the selected point's step and pattern 0 at first), a
 * depth for this fit alone, and the fit refined now with the form's values.
 */
function RefineOne({
  indexingId,
  values,
  step,
}: {
  indexingId: number
  values: StrainFormValues
  step: number
}) {
  const id = useId()
  const [stepText, setStepText] = useState(String(step))
  const [patternText, setPatternText] = useState("0")
  const [depthText, setDepthText] = useState("")
  const refine = useRefineStrainPattern()
  const valid = INDEX.test(stepText.trim()) && INDEX.test(patternText.trim())
  const run = () => {
    refine.mutate({
      indexingId,
      data: {
        frame_index: Number(stepText),
        pattern_index: Number(patternText),
        parameters: strainRequest(values, depthText),
      },
    })
  }
  const field = (
    key: string,
    label: string,
    value: string,
    set: (value: string) => void,
    width: string
  ) => (
    <label htmlFor={`${id}-${key}`} className="flex items-center gap-1.5">
      <span className="text-muted-foreground">{label}</span>
      <Input
        id={`${id}-${key}`}
        value={value}
        inputMode="decimal"
        className={cn("h-7", width)}
        onChange={(event) => {
          set(event.target.value)
        }}
      />
    </label>
  )
  const result = refine.data
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <section
        aria-label="Refine 1"
        className={cn(
          surface,
          "flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2 text-sm"
        )}
      >
        {field("step", "Step", stepText, setStepText, "w-20")}
        {field("pattern", "Pattern", patternText, setPatternText, "w-14")}
        {field("depth", "Depth (µm)", depthText, setDepthText, "w-20")}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto"
          disabled={!valid || refine.isPending}
          onClick={run}
        >
          Refine 1
        </Button>
      </section>
      {refine.isPending ? (
        <LoadingState label="Refining" />
      ) : refine.error ? (
        <ErrorState error={refine.error} onRetry={run} />
      ) : result ? (
        <StrainPointCard
          title={`Refine 1: step ${String(result.frame_index)}, pattern ${String(result.pattern_index)}`}
          onClose={() => {
            refine.reset()
          }}
        >
          <StrainPointDetails point={result} />
        </StrainPointCard>
      ) : null}
    </div>
  )
}
