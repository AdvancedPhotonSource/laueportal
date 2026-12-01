import { XIcon } from "lucide-react"

import { ApiError, useGetIndexingPoint, type PointDetails } from "@/api"
import { ErrorState } from "@/components/ErrorState"
import { LoadingState } from "@/components/LoadingState"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { formatSignificant } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useGoodnessLabel } from "./goodness-label"
import { shortLabel } from "./map-filter"
import type { ScopeParams } from "./viewer-store"

const fixed = (value: number | null, digits: number) =>
  value === null ? "—" : value.toFixed(digits)

/**
 * The clicked point's details (`GET …/points/{step}`), compact for the Color Map's left column: the
 * step and its frame, the detected peaks, the depth, the coordinates on the plotted axes and the
 * motor position, then each pattern, the clicked one marked.
 */
export function PointDetailsCard({
  indexingId,
  step,
  patternIndex,
  axes,
  scope,
  onClose,
}: {
  indexingId: number
  step: number
  /** The clicked record's pattern (-1: a frame-only record), when known. */
  patternIndex: number | null
  axes: readonly string[]
  scope: ScopeParams
  onClose: () => void
}) {
  const query = useGetIndexingPoint(indexingId, step, {
    axes: axes.join(","),
    ...scope,
  })
  return (
    <Card size="sm" role="region" aria-label="Clicked point details">
      <CardHeader className="flex items-center gap-2 py-1.5">
        <CardTitle>
          <h3>Point</h3>
        </CardTitle>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label="Close the point details"
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </CardHeader>
      <CardContent>
        {query.data ? (
          <Details point={query.data} patternIndex={patternIndex} />
        ) : query.error ? (
          query.error instanceof ApiError && query.error.status === 404 ? (
            <p className="text-muted-foreground">
              Step {step} is not in these results.
            </p>
          ) : (
            <ErrorState
              error={query.error}
              onRetry={() => void query.refetch()}
              refreshing={query.isFetching}
            />
          )
        ) : (
          <LoadingState label="Loading the point's details" />
        )}
      </CardContent>
    </Card>
  )
}

function Details({
  point,
  patternIndex,
}: {
  point: PointDetails
  patternIndex: number | null
}) {
  const [x = null, y = null, z = null] = point.sample_position
  const goodness = useGoodnessLabel()
  const rows: [string, string][] = [
    ["Step", String(point.step)],
    ["Frame", String(point.frame_id)],
    ["Peaks", String(point.n_peaks)],
  ]
  if (point.depth !== null) rows.push(["Depth", `${fixed(point.depth, 2)} µm`])
  for (const axis of point.coordinates)
    rows.push([
      shortLabel(axis.label),
      axis.value === null ? "—" : `${formatSignificant(axis.value)} µm`,
    ])
  rows.push(["Motor", `${fixed(x, 1)}, ${fixed(y, 1)}, ${fixed(z, 1)}`])
  if (!point.in_scope) rows.push(["Scope", "outside"])
  return (
    <div className="flex flex-col gap-2 text-xs">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 tabular-nums">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-mono break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {point.patterns.length === 0 ? (
        <p className="text-muted-foreground">No pattern</p>
      ) : (
        <table className="w-full tabular-nums">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="font-normal">Pattern</th>
              <th className="font-normal">Indexed</th>
              <th className="font-normal">{goodness}</th>
              <th className="font-normal" title="RMS error (°)">
                RMS (°)
              </th>
            </tr>
          </thead>
          <tbody className="font-mono">
            {point.patterns.map((pattern) => (
              <tr
                key={pattern.pattern_index}
                aria-current={
                  pattern.pattern_index === patternIndex ? "true" : undefined
                }
                title={pattern.in_scope ? undefined : "Outside the scope"}
                className={cn(
                  "aria-[current]:font-semibold",
                  !pattern.in_scope && "text-muted-foreground"
                )}
              >
                <td>{pattern.pattern_index}</td>
                <td>
                  {pattern.indexed
                    ? `${String(pattern.n_indexed)}/${String(point.n_peaks)}`
                    : "—"}
                </td>
                <td>{fixed(pattern.goodness, 1)}</td>
                <td>{fixed(pattern.rms_error_deg, 4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
