import { XIcon } from "lucide-react"
import type { ReactNode } from "react"

import { ApiError, useGetStrainPoint, type StrainPoint } from "@/api"
import { ErrorState } from "@/components/ErrorState"
import { LoadingState } from "@/components/LoadingState"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formatSignificant } from "@/lib/format"
import { cn } from "@/lib/utils"
import { PRESSED } from "./MapToolbar"
import { formatDegrees, formatStrain, STRAIN_UNIT } from "./strain"
import { FRAME_LABELS, STRAIN_FRAMES, type StrainFrame } from "./viewer-slices"
import { useIndexingViewerStore } from "./viewer-store"

const STATUS_LABELS: Record<string, string> = {
  converged: "Converged",
  insufficient_support: "Insufficient support",
  ill_conditioned: "Ill-conditioned",
  nonconverged: "Not converged",
  invalid_input: "Invalid input",
}

/**
 * A run's fit (`GET /strain-runs/{id}/point` by its row): its details, or why there are none. No
 * card of its own: the Strain panel holds it.
 */
export function StrainFitDetails({
  strainId,
  row,
}: {
  strainId: number
  row: number
}) {
  const query = useGetStrainPoint(strainId, { row })
  return query.data ? (
    <StrainPointDetails point={query.data} />
  ) : query.error ? (
    query.error instanceof ApiError && query.error.status === 404 ? (
      <p className="text-sm text-muted-foreground">Not in these results</p>
    ) : (
      <ErrorState
        error={query.error}
        onRetry={() => void query.refetch()}
        refreshing={query.isFetching}
      />
    )
  ) : (
    <LoadingState label="Loading the fit" />
  )
}

/** The inspector's card: its title, Close, and the details (or their state). */
export function StrainPointCard({
  title,
  onClose,
  children,
}: {
  title: string
  onClose?: () => void
  children: ReactNode
}) {
  return (
    <Card size="sm" role="region" aria-label="Strain fit">
      <CardHeader className="flex items-center gap-2 py-1.5">
        <CardTitle>
          <h3>{title}</h3>
        </CardTitle>
        {onClose && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            aria-label="Close the fit"
            onClick={onClose}
          >
            <XIcon aria-hidden />
          </Button>
        )}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

/**
 * One fit's details: its status, the scalars (strain in ×10⁻³), the deviatoric tensor in the chosen
 * frame, and each reflection with its residuals before and after the cutoff (kept or trimmed).
 */
export function StrainPointDetails({ point }: { point: StrainPoint }) {
  const frame = useIndexingViewerStore((state) => state.strain.frame)
  const setStrain = useIndexingViewerStore((state) => state.setStrain)
  const [p1 = null, p2 = null, p3 = null] = point.principal_strains
  const position = point.position
    ?.map((value) => (value === null ? "—" : formatSignificant(value)))
    .join(", ")
  const rows: [string, string][] = [
    ["Step", String(point.frame_index)],
    ["Pattern", String(point.pattern_index)],
  ]
  if (position) rows.push(["Position", `${position} µm`])
  rows.push(
    ["ε_vM", formatStrain(point.von_mises_strain)],
    ["γ_max", formatStrain(point.max_shear_strain)],
    [
      "ε₁, ε₂, ε₃",
      `${formatStrain(p1)}, ${formatStrain(p2)}, ${formatStrain(p3)}`,
    ],
    [
      "RMS kept / all",
      `${formatDegrees(point.rms_kept_error_deg)} / ${formatDegrees(point.rms_error_deg)}°`,
    ],
    [
      "Kept / input",
      `${String(point.n_reflections_kept)} / ${String(point.n_reflections_input)}`,
    ],
    [
      "Condition",
      point.condition_number === null
        ? "—"
        : formatSignificant(point.condition_number),
    ]
  )
  const tensor =
    frame === "crystal"
      ? point.tensor_crystal
      : frame === "sample"
        ? point.tensor_sample
        : point.tensor_beamline
  const converged = point.status === "converged"
  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge
          variant={converged ? "success" : "destructive"}
          title={point.message || undefined}
        >
          {STATUS_LABELS[point.status] ?? point.status}
        </Badge>
        {point.trim_skipped && (
          <Badge
            variant="outline"
            className="border-warning/50 bg-warning/15"
            title="The cutoff would leave too few reflections: the fit keeps all of them"
          >
            Trim skipped
          </Badge>
        )}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 tabular-nums">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-mono break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground">Strain {STRAIN_UNIT}</p>
      <section aria-label="Deviatoric tensor" className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground">Tensor</span>
          <ToggleGroup
            aria-label="Tensor frame"
            variant="outline"
            size="sm"
            spacing={0}
            value={[frame]}
            onValueChange={(value) => {
              const next = value[0] as StrainFrame | undefined
              if (next) setStrain({ frame: next })
            }}
          >
            {STRAIN_FRAMES.map((value) => (
              <ToggleGroupItem
                key={value}
                value={value}
                className={cn("h-6 px-2 text-xs", PRESSED)}
              >
                {FRAME_LABELS[value]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <TensorTable tensor={tensor} />
      </section>
      <ReflectionsTable point={point} />
    </div>
  )
}

const AXES = ["x", "y", "z"] as const

function TensorTable({ tensor }: { tensor: (number | null)[][] }) {
  return (
    <table className="w-full table-fixed text-right font-mono tabular-nums">
      <thead className="text-muted-foreground">
        <tr>
          <th className="w-6" />
          {AXES.map((axis) => (
            <th key={axis} scope="col" className="font-normal">
              {axis}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {AXES.map((axis, i) => (
          <tr key={axis}>
            <th
              scope="row"
              className="text-left font-normal text-muted-foreground"
            >
              {axis}
            </th>
            {AXES.map((other, j) => (
              <td key={other}>{formatStrain(tensor[i]?.[j])}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const pixel = (value: number | null | undefined) =>
  value === null || value === undefined ? "—" : value.toFixed(1)

/** Each reflection: its hkl, its measured position, its residual before (Δθ₀) and after (Δθ) the cutoff. */
function ReflectionsTable({ point }: { point: StrainPoint }) {
  if (point.reflections.length === 0) {
    return <p className="text-muted-foreground">No reflections</p>
  }
  return (
    <section aria-label="Reflections" className="flex flex-col gap-1">
      <span className="text-muted-foreground">
        Reflections ({point.reflections.length})
      </span>
      <div className="max-h-64 overflow-auto">
        <table className="w-full text-right tabular-nums [&_:is(td,th):not(:first-child)]:pl-2">
          <thead className="sticky top-0 bg-card text-muted-foreground">
            <tr>
              <th className="text-left font-normal whitespace-nowrap">hkl</th>
              <th className="font-normal whitespace-nowrap">x, y (px)</th>
              <th
                className="font-normal"
                title="Residual of the fit to all reflections (°)"
              >
                Δθ₀ (°)
              </th>
              <th
                className="font-normal"
                title="Residual of the reported fit (°)"
              >
                Δθ (°)
              </th>
              <th className="font-normal">E (keV)</th>
              <th className="text-left font-normal">Status</th>
            </tr>
          </thead>
          <tbody className="font-mono">
            {point.reflections.map((reflection) => (
              <tr
                key={reflection.peak_index}
                className={cn(!reflection.kept && "text-muted-foreground")}
              >
                <td className="text-left whitespace-nowrap">
                  {reflection.hkl.join(" ")}
                </td>
                <td className="whitespace-nowrap">
                  {pixel(reflection.measured_xy[0])},{" "}
                  {pixel(reflection.measured_xy[1])}
                </td>
                <td>
                  {formatDegrees(reflection.initial_angular_residual_deg)}
                </td>
                <td>{formatDegrees(reflection.angular_residual_deg)}</td>
                <td>
                  {reflection.predicted_energy_kev === null
                    ? "—"
                    : reflection.predicted_energy_kev.toFixed(3)}
                </td>
                <td className="text-left font-sans">
                  {reflection.kept ? "Kept" : "Trimmed"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
