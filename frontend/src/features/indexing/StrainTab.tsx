import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { CircleStopIcon, MapIcon, PlusIcon } from "lucide-react"
import { useState } from "react"

import {
  cancelJob,
  getListStrainRunsQueryKey,
  RunStatus,
  useListStrainRuns,
  type IndexingResultsSummary,
  type StrainRunItem,
} from "@/api"
import { ConfirmDialog } from "@/components/ConfirmDialog"
import { ErrorState } from "@/components/ErrorState"
import { LoadingState } from "@/components/LoadingState"
import { RunProgressBar } from "@/components/RunProgressBar"
import { RunStatusBadge } from "@/components/RunStatusBadge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { toastReport } from "@/features/jobs/report-toast"
import {
  jobRef,
  runEach,
  STOP_EXPLANATION,
  stopReport,
} from "@/features/jobs/run-monitor"
import { formatCount } from "@/lib/format"
import { failureStreak } from "@/lib/polling"
import { HELD_HINT } from "@/lib/run-status"
import {
  artifactText,
  formatStrain,
  isActiveRun,
  isReadyRun,
  runsRefetchInterval,
  settingsText,
} from "./strain"
import { StrainForm } from "./StrainForm"
import { STRAIN_COLOR, type IndexingView } from "./viewer-search"
import { useIndexingViewerStore } from "./viewer-store"

const LINK_CLASS = "text-link underline-offset-4 hover:underline"

/**
 * The Strain tab: the indexing run's strain runs (read again every 5 s while one is queued or
 * running; the query the Color Map shares), newest first, each with its status, settings, counts,
 * job and View on Color Map or Stop Run; and New Strain, the form with Refine 1 (open alone while
 * the run has no strain run). A run's map is the Color Map's Strain colour.
 */
export function StrainTab({
  indexingId,
  summary,
  view,
  onViewChange,
}: {
  indexingId: number
  summary: IndexingResultsSummary
  view: IndexingView
  onViewChange: (change: Partial<IndexingView>) => void
}) {
  const queryClient = useQueryClient()
  const [streak] = useState(failureStreak)
  const list = useListStrainRuns(indexingId, {
    query: {
      refetchInterval: (query) =>
        runsRefetchInterval(
          query.state.data?.runs,
          query.state.error,
          streak(query.state)
        ),
      refetchIntervalInBackground: false,
    },
  })
  const [creating, setCreating] = useState(false)
  const setMap = useIndexingViewerStore((state) => state.setMap)
  const reload = () =>
    queryClient.invalidateQueries({
      queryKey: getListStrainRunsQueryKey(indexingId),
    })

  if (!list.data) {
    return list.error ? (
      <ErrorState
        error={list.error}
        onRetry={() => void list.refetch()}
        retrying={list.isFetching}
      />
    ) : (
      <LoadingState label="Loading the strain runs" />
    )
  }
  const runs = list.data.runs
  const formOpen = creating || runs.length === 0

  return (
    <div className="flex flex-col gap-3">
      {list.error && (
        <ErrorState
          error={list.error}
          stale
          onRetry={() => void list.refetch()}
          refreshing={list.isFetching}
        />
      )}
      {runs.length > 0 && (
        <RunsCard
          runs={runs}
          selected={view.strain}
          formOpen={formOpen}
          onNew={() => {
            setCreating((open) => !open)
          }}
          onView={(strain) => {
            setMap({ panel: "strain" })
            onViewChange({ tab: "map", color: STRAIN_COLOR, strain })
          }}
          onStopped={() => void reload()}
        />
      )}
      {formOpen && (
        <StrainForm
          indexingId={indexingId}
          summary={summary}
          step={view.point}
          onCreated={(strain) => {
            setCreating(false)
            onViewChange({ strain })
            void reload()
          }}
          onClose={
            runs.length > 0
              ? () => {
                  setCreating(false)
                }
              : undefined
          }
        />
      )}
    </div>
  )
}

/**
 * The runs, newest first: each one's label, status (with progress, Held, or why its file cannot be
 * read), settings, fits, median von Mises strain, job, and View on Color Map (ready) or Stop Run
 * (queued or running); New Strain in the header.
 */
function RunsCard({
  runs,
  selected,
  formOpen,
  onNew,
  onView,
  onStopped,
}: {
  runs: readonly StrainRunItem[]
  /** The URL's run, marked. */
  selected: number | undefined
  formOpen: boolean
  onNew: () => void
  onView: (strainId: number) => void
  /** After a Stop Run: the runs are read again. */
  onStopped: () => void
}) {
  const [stopping, setStopping] = useState<StrainRunItem | null>(null)
  const stop = async (run: StrainRunItem) => {
    const ref = jobRef({
      job_id: run.job.job_id,
      run: {
        kind: "strain",
        id: run.strain_id,
        label: run.label,
        indexing_id: run.indexing_id,
      },
      status: run.job.status,
      target: "local",
    })
    const outcomes = await runEach([ref], (id) => cancelJob(id))
    toastReport(stopReport(outcomes, "Stop Run"))
    onStopped()
  }
  return (
    <Card size="sm" role="region" aria-label="Strain runs">
      <CardHeader className="flex items-center gap-2 py-1.5">
        <CardTitle>
          <h2>Strain Runs</h2>
        </CardTitle>
        <Button
          size="sm"
          variant={formOpen ? "outline" : "default"}
          className="ml-auto"
          aria-expanded={formOpen}
          onClick={onNew}
        >
          <PlusIcon data-icon="inline-start" aria-hidden />
          New Strain
        </Button>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Run</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Settings</TableHead>
              <TableHead className="text-right">Fits</TableHead>
              <TableHead className="text-right">Median ε_vM (×10⁻³)</TableHead>
              <TableHead>Job</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.map((run) => {
              const summary = isReadyRun(run) ? run.artifact.summary : null
              const problem = summary ? null : artifactText(run)
              const ended =
                run.job.status !== RunStatus.queued &&
                run.job.status !== RunStatus.running
              return (
                <TableRow
                  key={run.strain_id}
                  aria-current={run.strain_id === selected ? "true" : undefined}
                  className="aria-[current]:bg-muted/50"
                >
                  <TableCell>
                    <span className="font-mono font-medium">{run.label}</span>
                    {run.name && (
                      <span className="ml-2 inline-block max-w-48 truncate align-bottom text-muted-foreground">
                        {run.name}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap items-center gap-2">
                      <RunStatusBadge status={run.job.status} />
                      {run.job.held && run.job.status === RunStatus.queued && (
                        <span
                          className="text-xs text-muted-foreground"
                          title={HELD_HINT}
                        >
                          Held
                        </span>
                      )}
                    </span>
                    {ended && problem && (
                      <span className="mt-0.5 block max-w-64 text-xs break-words whitespace-normal text-muted-foreground">
                        {problem}
                        {(run.artifact.detail ?? run.job.message)
                          ? `: ${run.artifact.detail ?? run.job.message ?? ""}`
                          : ""}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {settingsText(run.parameters)}
                  </TableCell>
                  <TableCell className="text-right">
                    {summary ? (
                      <span className="font-mono tabular-nums">
                        {formatCount(summary.n_converged)} /{" "}
                        {formatCount(summary.n_fits)}
                      </span>
                    ) : run.job.status === RunStatus.running ? (
                      <RunProgressBar
                        className="min-w-36"
                        fitProgress={run.fit_progress ?? null}
                        status={run.job.status}
                      />
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">
                    {summary ? formatStrain(summary.median_von_mises) : "—"}
                  </TableCell>
                  <TableCell>
                    <Link
                      to="/jobs/$jobId"
                      params={{ jobId: String(run.job.job_id) }}
                      className={LINK_CLASS}
                    >
                      Job {run.job.job_id}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right">
                    {summary ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          onView(run.strain_id)
                        }}
                      >
                        <MapIcon data-icon="inline-start" aria-hidden />
                        View on Color Map
                      </Button>
                    ) : isActiveRun(run) ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setStopping(run)
                        }}
                      >
                        <CircleStopIcon data-icon="inline-start" aria-hidden />
                        Stop Run
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </CardContent>
      {stopping && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setStopping(null)
          }}
          title={`Stop ${stopping.label}?`}
          description={STOP_EXPLANATION}
          confirmLabel="Stop Run"
          destructive
          onConfirm={() => stop(stopping)}
        />
      )}
    </Card>
  )
}
