import { keepPreviousData } from "@tanstack/react-query"
import { InfoIcon } from "lucide-react"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"

import {
  getGetStrainMapQueryKey,
  MapColor,
  useGetStrainMap,
  useListStrainRuns,
  useMapFields,
  useMapProduct,
  useStrainFields,
  type GetStrainMapParams,
  type IndexingResultsSummary,
  type MapFields,
  type MapProduct,
  type StrainMap,
} from "@/api"
import { ErrorState } from "@/components/ErrorState"
import { LoadingState } from "@/components/LoadingState"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { BUSY_RETRY } from "@/lib/busy"
import { formatCount, formatSignificant } from "@/lib/format"
import { failureStreak } from "@/lib/polling"
import { surface } from "@/lib/styles"
import { cn } from "@/lib/utils"
import {
  ColorBar,
  colormapRgb,
  createCameraFeed,
  MAP_AUTO_RANGE,
  PointCloud3DView,
  resolveRange,
  scalarLookup,
  ScatterView,
  useDistribution,
  useLinkedSelection,
  type CameraFeed,
  type CloudPlane,
  type GuideLine,
  type PointFilter,
  type ScatterColors,
  type ScatterSelection,
  type SelectionStore,
} from "@/viz"
import {
  normalOptions,
  type ClipState,
  type FieldsFailure,
} from "./ClipFilterPanel"
import {
  ColorMapControls,
  ScalarPaletteControls,
  type StrainRuns,
} from "./ColorMapControls"
import { MapLegend } from "./MapLegend"
import { MapSidePanel } from "./MapSidePanel"
import { MapToolbar, PRESSED } from "./MapToolbar"
import { PointDetailsCard } from "./PointDetailsCard"
import { StrainSidePanel, type ReadFailure } from "./StrainPanel"
import { legendCaption, legendOf, mapRequest, resolveAxes } from "./color-map"
import {
  clipGuides,
  clipNormal,
  clipPosition,
  cloudPlane,
  fieldsMatch,
  filterRecords,
  HOME_VIEW,
  keptPairs,
  normalChoices,
  normalWeights,
  projectRecords,
  shortLabel,
  viewPresets,
  type FilterResult,
} from "./map-filter"
import {
  activeStrainRun,
  artifactText,
  isReadyRun,
  isStrainField,
  isStrainQuantity,
  joinStrainToMap,
  mergeMapFields,
  resolveStrainRuns,
  strainFieldsWanted,
  strainFilterFields,
  quantityInfo,
  quantityTitle,
  runsRefetchInterval,
  strainRange,
  strainScale,
  type StrainJoin,
  type StrainQuantity,
} from "./strain"
import { STRAIN_COLOR, type IndexingView } from "./viewer-search"
import {
  FILTERED_STYLES,
  isScalarMode,
  strainColorbar,
  type ClipSettings,
  type FilteredStyleChoice,
  type ScalarMode,
} from "./viewer-slices"
import { useLastGood } from "./use-last-good"
import { useIndexingViewerStore, useScopeParams } from "./viewer-store"

/**
 * The Color Map tab: the top strip (2D/3D, axes, marker, non-indexed; MapToolbar); the colour
 * controls with the legend and the clicked point's details on the left; the map in 2D
 * (ScatterView) or 3D (PointCloud3DView) with a scalar mode's colorbar and the bar under it (how
 * the records the filter leaves out are drawn, the count kept, "Use as selection"); and the right
 * panel (Clip & Filter, Crystal, Strain; MapSidePanel). The map's request carries the scope
 * (useScopeParams) and only what the colour mode reads; a scalar mode's palette, reverse and range
 * recolour in the browser and never refetch it. The filter steps read the map fields product
 * (`GET …/map/fields`), fetched only while a step exists or the Clip & Filter tab is open; the
 * filter and the clip run in the browser.
 *
 * The Strain colour (`color=strain`) draws the N Indexed product's records (so the axes, the clip,
 * the filter and the linked selection work as for any mode) coloured by a strain run's quantity,
 * joined by step and pattern (`joinStrainToMap`); a record without a fit is drawn non-indexed. The
 * strain map is read while the colour is Strain or the Strain panel is open.
 */
export function ColorMapTab({
  indexingId,
  summary,
  view,
  onViewChange,
  selectionStore,
}: {
  indexingId: number
  summary: IndexingResultsSummary
  view: IndexingView
  onViewChange: (change: Partial<IndexingView>) => void
  /** The page's linked selection (shared with the pole figure). */
  selectionStore: SelectionStore
}) {
  const map = useIndexingViewerStore((state) => state.map)
  const pole = useIndexingViewerStore((state) => state.pole)
  const setScope = useIndexingViewerStore((state) => state.setScope)
  const scope = useScopeParams()
  const strainMode = view.color === STRAIN_COLOR
  // Strain colours the N Indexed product's records.
  const color: MapColor =
    view.color === STRAIN_COLOR ? MapColor.n_indexed : view.color

  const storedAxes = view.mode === "3d" ? map.axes3d : map.axes2d
  const axes = useMemo(
    () => resolveAxes(storedAxes, summary.axes, view.mode),
    [summary, storedAxes, view.mode]
  )
  const modeChoice = summary.color_modes.find((mode) => mode.value === color)
  const unavailable =
    modeChoice && !modeChoice.available
      ? (modeChoice.reason ??
        "This colour mode is not available for these results.")
      : null
  const request = useMemo(
    () =>
      axes
        ? mapRequest({
            indexingId,
            color,
            axes,
            map,
            pole,
            hkl: view.hkl,
            scope,
          })
        : null,
    [indexingId, color, view.hkl, axes, map, pole, scope]
  )
  const query = useMapProduct(indexingId, request?.params ?? {}, {
    enabled: Boolean(request?.params) && !unavailable,
  })
  const product = useLastGood(query.data)
  // The 3D view needs a product with z; while it loads, the 2D one is not shown in its place.
  const shown =
    product && (product.z !== null) === (view.mode === "3d")
      ? product
      : undefined

  const strain = useStrainColoring(indexingId, view, shown, strainMode)
  const openStrainTab = () => {
    onViewChange({ tab: "strain" })
  }

  // A product is stale when the one asked for failed, cannot be asked for, or is still coming.
  // A mode that cannot be drawn leaves the last map (another mode's) on screen: the hint says so.
  const previous = shown ? " Showing the previous map." : ""
  const strainNotice = strainMode ? strain.notice : null
  // A failed re-read keeps the last strain map drawn under its error.
  const strainBlocked =
    strainNotice !== null &&
    !(strainNotice.kind === "error" && strainNotice.stale)
  const notice: ReactNode = strainNotice ? (
    strainNotice.kind === "error" ? (
      <ErrorState
        error={strainNotice.error}
        stale={strainNotice.stale}
        onRetry={strainNotice.retry}
        retrying={strainNotice.retrying}
      />
    ) : (
      <Notice>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{strainNotice.text}</span>
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-link"
            onClick={openStrainTab}
          >
            Open Strain tab
          </Button>
        </span>
      </Notice>
    )
  ) : unavailable ? (
    <Notice>{unavailable + previous}</Notice>
  ) : request?.blocked ? (
    <Notice>{request.blocked + previous}</Notice>
  ) : query.error && shown ? (
    <ErrorState
      error={query.error}
      stale
      onRetry={() => void query.refetch()}
      retrying={query.isFetching}
    />
  ) : null

  // The selected point's pattern is the URL's (a click writes it; the Strain panel switches it).
  const clickedPattern = view.pattern ?? null
  // Stable while the product is (a 304 keeps it), so a revalidation redraws nothing; the page's
  // onViewChange is a new function each render, so the latest one is read through a ref.
  const viewChange = useRef(onViewChange)
  useLayoutEffect(() => {
    viewChange.current = onViewChange
  })
  // The Strain colour, the Strain panel and a strain filter step name the run they use in the URL
  // (and so in a copied link), written once the runs are read: the filter's run, the active run, or
  // the run that replaces one this indexing run does not have (`resolveStrainRuns`).
  const strainPanelOpen = map.panel === "strain" && !map.cellCollapsed
  const filterPanelOpen = map.panel === "filter" && !map.cellCollapsed
  const strainFiltered = map.filterSteps.some(
    (step) => step.on && isStrainField(step.field)
  )
  const resolved = resolveStrainRuns(strain.runs.runs, view.strain, {
    colour: strainMode,
    panel: strainPanelOpen,
    filter: strainFiltered,
  })
  const pinnedRun = resolved.urlRun
  useEffect(() => {
    if (pinnedRun !== undefined) viewChange.current({ strain: pinnedRun })
  }, [pinnedRun])
  const onPointClick = useCallback(
    (index: number) => {
      if (!shown) return
      const pattern = shown.patternIndex[index] ?? -1
      viewChange.current({
        point: shown.step[index],
        pattern: pattern >= 0 ? pattern : undefined,
      })
    },
    [shown]
  )

  const steps = map.filterSteps
  const fieldsWanted = steps.length > 0 || filterPanelOpen
  const fieldsQuery = useMapFields(indexingId, scope, {
    enabled: fieldsWanted,
  })
  const indexingFields =
    shown && fieldsMatch(fieldsQuery.data, shown) ? fieldsQuery.data : null
  // A ready strain run's fields join the map's while the filter panel is open or a strain step is
  // on, in any colour (`strainFieldsWanted` gates the read and the join alike); strain is in ×10⁻³,
  // the tensor components in the chosen frame.
  const strainFrame = useIndexingViewerStore((state) => state.strain.frame)
  const filterRun = resolved.filterRun
  const wantStrainFields = strainFieldsWanted(steps, filterPanelOpen)
  const strainFieldsQuery = useStrainFields(
    filterRun?.strain_id ?? 0,
    strainFrame,
    { enabled: filterRun !== null && wantStrainFields, rule: BUSY_RETRY }
  )
  const strainFieldsData = filterRun ? strainFieldsQuery.data : undefined
  const strainFields = useMemo(
    () =>
      strainFilterFields(
        strainFieldsData,
        shown,
        strainFrame,
        wantStrainFields
      ),
    [strainFieldsData, shown, strainFrame, wantStrainFields]
  )
  const fields = useMemo(
    () => mergeMapFields(indexingFields, strainFields),
    [indexingFields, strainFields]
  )
  const strainSource =
    filterRun && strainFields
      ? filterRun.name
        ? `${filterRun.label} · ${filterRun.name}`
        : filterRun.label
      : null
  // A fields read that failed (once its busy retries ran out), shown in the filter panel with Retry.
  const fieldsFailures: FieldsFailure[] = []
  if (fieldsWanted && fieldsQuery.error)
    fieldsFailures.push({
      what: "map",
      error: fieldsQuery.error,
      stale: fieldsQuery.data !== undefined,
      retry: () => void fieldsQuery.refetch(),
      retrying: fieldsQuery.isFetching,
    })
  if (filterRun && wantStrainFields && strainFieldsQuery.error)
    fieldsFailures.push({
      what: "strain",
      error: strainFieldsQuery.error,
      stale: strainFieldsQuery.data !== undefined,
      retry: () => void strainFieldsQuery.refetch(),
      retrying: strainFieldsQuery.isFetching,
    })
  const filter = useMapFilter(indexingId, shown, fields, view.mode)
  // The 3D map's camera, for the crystal view's "Follow map" (lab axes in order only).
  const [feed] = useState<CameraFeed>(createCameraFeed)
  const followable =
    view.mode === "3d" && shown?.meta.axes.join(",") === "Xlab,Ylab,Zlab"
  const axisLabels = useMemo(
    () => Object.fromEntries(summary.axes.map((a) => [a.value, a.label])),
    [summary.axes]
  )

  const scalarColor =
    !strainMode && shown && isScalarMode(shown.meta.color)
      ? shown.meta.color
      : null
  const legendColor = strainMode
    ? null
    : shown
      ? legendOf(shown.meta.color)
      : legendOf(color)
  const legendSurface = legendColor === "pole_hsv" ? pole.surface : map.surface

  // The right panel is a column of its own on a wide screen (a strip when collapsed), so a click
  // never narrows the map; below that it follows the map.
  return (
    <div className="flex flex-col gap-3">
      <MapToolbar
        view={view}
        onViewChange={onViewChange}
        axisChoices={summary.axes}
        axes={axes}
      />
      <div
        className={cn(
          "grid gap-3 md:grid-cols-[14.5rem_minmax(0,1fr)]",
          map.cellCollapsed
            ? "xl:grid-cols-[14.5rem_minmax(0,1fr)_2.5rem]"
            : "xl:grid-cols-[14.5rem_minmax(0,1fr)_24rem]"
        )}
      >
        <div className="flex min-w-0 flex-col gap-3">
          <aside
            aria-label="Color map settings"
            className={cn(surface, "h-fit p-3")}
          >
            <ColorMapControls
              indexingId={indexingId}
              view={view}
              onViewChange={onViewChange}
              colorModes={summary.color_modes}
              strain={strain.runs}
              legend={
                strainMode ? null : isScalarMode(color) ? (
                  <ScalarPaletteControls color={color} />
                ) : legendColor ? (
                  <MapLegend
                    indexingId={indexingId}
                    legend={legendColor}
                    caption={legendCaption(
                      shown?.meta.color ?? color,
                      legendSurface
                    )}
                  />
                ) : null
              }
            />
          </aside>
          {view.point !== undefined && axes && (
            <PointDetailsCard
              key={view.point}
              indexingId={indexingId}
              step={view.point}
              patternIndex={clickedPattern}
              axes={axes}
              scope={scope}
              onClose={() => {
                onViewChange({ point: undefined })
              }}
            />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          {notice}
          {strainBlocked ? null : strainMode && shown && !strain.coloring ? (
            <LoadingState label="Loading the strain map" />
          ) : shown ? (
            <MapPlot
              product={shown}
              scalarColor={scalarColor}
              strain={strainMode ? strain.coloring : null}
              mode={view.mode}
              selectionStore={selectionStore}
              updating={
                (query.isFetching && query.data !== shown) ||
                (strainMode && strain.updating)
              }
              onPointClick={onPointClick}
              filter={filter}
              feed={followable ? feed : null}
            />
          ) : query.error ? (
            <ErrorState
              error={query.error}
              onRetry={() => void query.refetch()}
              retrying={query.isFetching}
            />
          ) : notice ? null : !axes ? (
            <Notice>
              These results have too few axes for a {view.mode.toUpperCase()}{" "}
              map.
            </Notice>
          ) : (
            <LoadingState label="Loading the colour map" />
          )}
        </div>
        <div className="h-fit md:col-start-2 xl:sticky xl:top-4 xl:col-start-auto">
          <MapSidePanel
            indexingId={indexingId}
            step={axes ? view.point : undefined}
            patternIndex={clickedPattern}
            axes={axes ?? []}
            scope={scope}
            feed={followable ? feed : null}
            fields={fields}
            fieldsFailures={fieldsFailures}
            strainSource={strainSource}
            strainMode={strainMode}
            clipState={
              filter?.clipState ??
              emptyClipState(axes ?? [], axisLabels, map.clip)
            }
            stepCounts={filter?.result.stepCounts ?? steps.map(() => null)}
            clipCount={filter?.result.clipCount ?? null}
            strain={
              <StrainSidePanel
                runs={strain.runs.runs}
                active={strain.runs.active}
                join={strain.coloring?.join ?? null}
                step={axes ? view.point : undefined}
                patternIndex={clickedPattern}
                onPatternChange={(pattern) => {
                  onViewChange({ pattern })
                }}
                pattern0Only={scope.pattern0_only}
                onLoadAllPatterns={() => {
                  setScope({ pattern0Only: false })
                }}
                onOpenStrainTab={openStrainTab}
                runsFailure={strain.runsFailure}
                mapFailure={strain.mapFailure}
              />
            }
          />
        </div>
      </div>
    </div>
  )
}

/** A strain run's quantity on the shown product's records. */
interface StrainColoring {
  /** The strain run drawn. */
  strainId: number
  join: StrainJoin
  /** The quantity drawn (the previous one while the next loads). */
  quantity: StrainQuantity
  /** The frame of the tensor component drawn (the map's, the previous while the next loads). */
  frame: string
  /** The strain map's flags, by the join's fit index. */
  map: StrainMap
}

/** Why the Strain colour draws no map: a line (with the way to the Strain tab), or a failed read. */
type StrainNotice =
  | { kind: "text"; text: string }
  | {
      kind: "error"
      error: unknown
      stale: boolean
      retry: () => void
      retrying: boolean
    }

/**
 * The indexing run's strain runs (read again every 5 s while one is queued or running; the query
 * the Strain tab shares), the run shown (`activeStrainRun`) and, while the colour is Strain or the
 * Strain panel is open and the run is ready, its map for the chosen quantity joined onto the shown
 * product.
 */
function useStrainColoring(
  indexingId: number,
  view: IndexingView,
  shown: MapProduct | undefined,
  strainMode: boolean
): {
  runs: StrainRuns
  coloring: StrainColoring | null
  updating: boolean
  notice: StrainNotice | null
  runsFailure: ReadFailure | null
  mapFailure: ReadFailure | null
} {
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
  const runs = list.data?.runs
  const active = useMemo(
    () => (runs ? activeStrainRun(runs, view.strain) : null),
    [runs, view.strain]
  )
  const ready = active && isReadyRun(active) ? active : null
  const settings = useIndexingViewerStore((state) => state.strain)
  const panelOpen = useIndexingViewerStore(
    (state) => state.map.panel === "strain" && !state.map.cellCollapsed
  )
  const strainId = ready?.strain_id ?? 0
  const params: GetStrainMapParams = {
    quantity: settings.quantity,
    ...(quantityInfo(settings.quantity).tensor && { frame: settings.frame }),
  }
  const [mapUrl] = getGetStrainMapQueryKey(strainId)
  const query = useGetStrainMap(strainId, params, {
    query: {
      enabled: ready !== null && (strainMode || panelOpen),
      ...BUSY_RETRY,
      // The previous quantity's map while the next loads, never another run's.
      placeholderData: (previous, previousQuery) =>
        previousQuery?.queryKey[0] === mapUrl
          ? keepPreviousData(previous)
          : undefined,
    },
  })
  const data = ready ? query.data : undefined
  const join = useMemo(
    () => (data && shown ? joinStrainToMap(data, shown) : null),
    [data, shown]
  )
  const drawnRunId = ready?.strain_id
  const coloring = useMemo<StrainColoring | null>(
    () =>
      join && data && drawnRunId !== undefined
        ? {
            strainId: drawnRunId,
            join,
            map: data,
            quantity: isStrainQuantity(data.quantity)
              ? data.quantity
              : settings.quantity,
            frame: data.frame,
          }
        : null,
    [drawnRunId, join, data, settings.quantity]
  )

  let notice: StrainNotice | null = null
  if (!runs) {
    if (list.error)
      notice = {
        kind: "error",
        error: list.error,
        stale: false,
        retry: () => void list.refetch(),
        retrying: list.isFetching,
      }
  } else if (!active) {
    notice = { kind: "text", text: "No strain run yet" }
  } else if (!ready) {
    notice = { kind: "text", text: artifactText(active) ?? active.label }
  } else if (query.error) {
    notice = {
      kind: "error",
      error: query.error,
      stale: data !== undefined,
      retry: () => void query.refetch(),
      retrying: query.isFetching,
    }
  }
  return {
    runs: { runs, active },
    coloring,
    updating: query.isPlaceholderData,
    notice,
    runsFailure: list.error
      ? {
          error: list.error,
          retry: () => void list.refetch(),
          retrying: list.isFetching,
        }
      : null,
    mapFailure:
      ready && query.error
        ? {
            error: query.error,
            retry: () => void query.refetch(),
            retrying: query.isFetching,
          }
        : null,
  }
}

/** What the map's filter and clip make of the shown product. */
export interface MapFilter {
  result: FilterResult
  /** The views' filter: null while nothing is filtered or the style is "show". */
  pointFilter: PointFilter | null
  plane: CloudPlane | null
  guides: GuideLine[] | null
  clipState: ClipState
  /** A filter step or the clip is on. */
  active: boolean
}

/** The clip's state while the map for these axes loads (its normal as stored, when they make it). */
function emptyClipState(
  axes: readonly string[],
  labels: Readonly<Record<string, string>>,
  clip: ClipSettings
): ClipState {
  const normals = normalChoices(axes)
  return {
    normal: clipNormal(clip, axes),
    normals: normalOptions(normals, labels),
    range: null,
    position: null,
  }
}

/**
 * The filter steps and the clip applied to the shown product (in the browser): which records they
 * keep, the counts, the plane (3D) or its lines (2D), and the clip's state for the panel.
 */
function useMapFilter(
  indexingId: number,
  product: MapProduct | undefined,
  fields: MapFields | null,
  mode: IndexingView["mode"]
): MapFilter | null {
  const steps = useIndexingViewerStore((state) => state.map.filterSteps)
  const clip = useIndexingViewerStore((state) => state.map.clip)
  const style = useIndexingViewerStore((state) => state.map.filteredStyle)
  const axes = product?.meta.axes
  const axisKey = axes?.join(",") ?? ""
  const normal = axes ? clipNormal(clip, axes) : ""
  const weights = useMemo(
    () => (axes ? normalWeights(normal, axes) : null),
    // axisKey stands for the axes' values
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [normal, axisKey]
  )
  const projection = useMemo(
    () => (product && weights ? projectRecords(product, weights) : null),
    [product, weights]
  )
  const position = clipPosition(
    clip,
    indexingId,
    normal,
    projection?.range ?? null
  )
  const result = useMemo(
    () =>
      product
        ? filterRecords(
            product,
            fields,
            steps,
            projection ? { settings: clip, projection, position } : null
          )
        : null,
    [product, fields, steps, clip, projection, position]
  )
  const active = steps.some((step) => step.on) || clip.on
  const keep = result?.keep
  const pointFilter = useMemo<PointFilter | null>(
    () => (keep && active && style !== "show" ? { keep, style } : null),
    [keep, active, style]
  )
  const labels = product
    ? Object.fromEntries(
        product.meta.axes.map((axis, k) => [
          axis,
          product.meta.axis_labels[k] ?? axis,
        ])
      )
    : {}
  const shownPlane =
    clip.on && weights && position !== null ? { weights, position } : null
  const plane = useMemo(
    () =>
      shownPlane && mode === "3d"
        ? cloudPlane(shownPlane.weights, shownPlane.position)
        : null,
    // the plane's numbers, not the object
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shownPlane?.weights, shownPlane?.position, mode]
  )
  const guides = useMemo(
    () =>
      shownPlane && mode === "2d"
        ? clipGuides(
            shownPlane.weights,
            clip.kind,
            shownPlane.position,
            clip.thickness
          )
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shownPlane?.weights, shownPlane?.position, mode, clip.kind, clip.thickness]
  )
  if (!product || !axes || !result) return null
  return {
    result,
    pointFilter,
    plane,
    guides,
    active,
    clipState: {
      normal,
      normals: normalOptions(normalChoices(axes), {
        ...labels,
        Hlab: "H lab",
        Flab: "F lab (surface normal)",
        H: "H",
        F: "F (surface normal)",
      }),
      range: projection?.range ?? null,
      position,
    },
  }
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <Alert>
      <InfoIcon aria-hidden />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}

/** The map (2D or 3D), its scalar colorbar and the hover readout. */
function MapPlot({
  product,
  scalarColor,
  strain,
  mode,
  selectionStore,
  updating,
  onPointClick,
  filter,
  feed,
}: {
  product: MapProduct
  scalarColor: ScalarMode | null
  /** The Strain colour's values, palette and colorbar instead of the product's. */
  strain: StrainColoring | null
  mode: IndexingView["mode"]
  selectionStore: SelectionStore
  updating: boolean
  onPointClick: (index: number) => void
  filter: MapFilter | null
  /** Where the 3D view reports its camera (the crystal view follows it). */
  feed: CameraFeed | null
}) {
  const markerSize = useIndexingViewerStore((state) => state.map.markerSize)
  const nonIndexed = useIndexingViewerStore((state) => state.map.nonIndexed)
  const scalar = useIndexingViewerStore((state) =>
    scalarColor ? state.map.scalar[scalarColor] : null
  )
  const setScalar = useIndexingViewerStore((state) => state.setScalar)
  const strainSettings = useIndexingViewerStore((state) => state.strain)
  const setStrainColorbar = useIndexingViewerStore(
    (state) => state.setStrainColorbar
  )
  const selection = useLinkedSelection(selectionStore)

  const strainInfo = strain ? quantityInfo(strain.quantity) : null
  const strainBar = strain
    ? strainColorbar(strainSettings, strain.quantity)
    : null
  const values = strain
    ? strain.join.values
    : product.colors.kind === "scalar"
      ? product.colors.values
      : null
  const { distribution, error, retry, matches } = useDistribution(values)
  // Strain values change meaning with the quantity: they are coloured only with their own
  // distribution, never the previous quantity's.
  const strainDist = strain && matches ? distribution : null
  const range = strainInfo
    ? strainBar && strainDist
      ? // No fit with a value: every record is drawn non-indexed, on any range.
        (strainRange(strainBar, strainDist, strainInfo.signed) ?? [0, 1])
      : null
    : ((scalar && distribution
        ? resolveRange(scalar.colorbar, distribution)
        : null) ??
      product.meta.range ??
      null)

  // The colour table changes only with these values: a drag recolours, nothing is fetched.
  const palette = strainInfo ? strainInfo.colormap : scalar?.palette
  const reverse = strainInfo ? false : (scalar?.reverse ?? false)
  const lo = range?.[0]
  const hi = range?.[1]
  // A signed quantity is linear (`strainScale`), as its symmetric ColorBar shows.
  const strainApplied =
    strainBar && strainInfo ? strainScale(strainBar, strainInfo.signed) : null
  const scaleKind = strainApplied ? strainApplied.kind : scalar?.colorbar.scale
  const gamma = strainApplied ? strainApplied.gamma : scalar?.colorbar.gamma
  const lookup = useMemo(
    () =>
      palette && lo !== undefined && hi !== undefined && scaleKind && gamma
        ? scalarLookup(colormapRgb(palette, reverse), lo, hi, {
            kind: scaleKind,
            gamma,
          })
        : null,
    [palette, reverse, lo, hi, scaleKind, gamma]
  )

  const strainValues = strain?.join.values
  const colors = useMemo<ScatterColors | null>(() => {
    if (strainValues) {
      return lookup ? { kind: "lookup", values: strainValues, lookup } : null
    }
    if (product.colors.kind === "rgb") {
      const { r, g, b } = product.colors
      return { kind: "rgb", r, g, b }
    }
    return lookup
      ? { kind: "lookup", values: product.colors.values, lookup }
      : null
  }, [product, lookup, strainValues])
  // The orientation modes draw the records without an orientation in the not-indexed style; the
  // scalar modes the records without a value (NaN); Strain the records without a fit's value.
  const strainIndexed = strain?.join.indexed
  const indexed = useMemo(
    () =>
      strainIndexed ??
      (product.colors.kind === "scalar"
        ? Uint8Array.from(product.colors.values, (v) =>
            Number.isFinite(v) ? 1 : 0
          )
        : product.indexed),
    [product, strainIndexed]
  )
  // Strain: what is drawn, with its own values, flags, distribution and title. While a new
  // quantity's distribution is computed, the previous strain colours stay on the same records.
  const freshStrain = useMemo(
    () =>
      strain && lookup && colors && strainDist
        ? { product, strain, colors, indexed, distribution: strainDist }
        : undefined,
    [product, strain, lookup, colors, indexed, strainDist]
  )
  const lastStrain = useLastGood(freshStrain)
  const drawnStrain = strain
    ? (freshStrain ??
      (lastStrain?.product === product &&
      lastStrain.strain.strainId === strain.strainId
        ? lastStrain
        : undefined))
    : undefined
  const drawColors = strain ? (drawnStrain?.colors ?? null) : colors
  const drawIndexed = drawnStrain?.indexed ?? indexed
  const shownStrain = drawnStrain?.strain ?? strain
  const shownInfo = shownStrain ? quantityInfo(shownStrain.quantity) : null

  // The 3D view adds the point's x, y and z itself.
  const renderTooltip = (index: number) => (
    <PointReadout
      product={product}
      strain={shownStrain}
      index={index}
      coordinates={mode !== "3d"}
    />
  )
  const [xLabel = "", yLabel = "", zLabel = ""] = product.meta.axis_labels
  // Memoized with the callbacks, so a render that changes nothing (a 304) does not redraw the view.
  const axes2d = useMemo(() => ({ x: xLabel, y: yLabel }), [xLabel, yLabel])
  const axes3d = useMemo(
    () => ({ x: xLabel, y: yLabel, z: zLabel }),
    [xLabel, yLabel, zLabel]
  )
  const onSelect = useCallback(
    (selected: ScatterSelection) => {
      selectionStore.select(selected.pairs)
    },
    [selectionStore]
  )
  const presets = useMemo(
    () =>
      viewPresets(product.meta.axes, product.meta.axis_labels.map(shortLabel)),
    [product.meta.axes, product.meta.axis_labels]
  )
  const onCameraChange = feed?.set

  return (
    <div className="flex flex-col gap-2">
      <div
        className={cn(
          surface,
          "relative h-[clamp(20rem,62vh,44rem)] overflow-hidden"
        )}
        aria-busy={updating || undefined}
      >
        {drawColors &&
          (mode === "3d" && product.z ? (
            <PointCloud3DView
              data={{
                x: product.x,
                y: product.y,
                z: product.z,
                colors: drawColors,
                indexed: drawIndexed,
                step: product.step,
                patternIndex: product.patternIndex,
              }}
              axes={axes3d}
              markerSize={markerSize}
              nonIndexedColor={nonIndexed}
              selection={selection}
              onPointClick={onPointClick}
              renderTooltip={renderTooltip}
              filter={filter?.pointFilter ?? null}
              plane={filter?.plane ?? null}
              home={HOME_VIEW}
              presets={presets}
              onCameraChange={onCameraChange}
              label="Colour map (3D)"
            />
          ) : (
            <ScatterView
              key={product.meta.axes.join(",")}
              data={{
                x: product.x,
                y: product.y,
                colors: drawColors,
                indexed: drawIndexed,
                step: product.step,
                patternIndex: product.patternIndex,
              }}
              axes={axes2d}
              equalAspect={product.meta.spatial_axes}
              markerSize={markerSize}
              markerShape="square"
              nonIndexedColor={nonIndexed}
              selection={selection}
              onSelect={onSelect}
              onPointClick={onPointClick}
              renderTooltip={renderTooltip}
              filter={filter?.pointFilter ?? null}
              guides={filter?.guides ?? null}
              label="Colour map"
            />
          ))}
        {updating && (
          <p
            role="status"
            className="absolute bottom-2 left-2 rounded bg-background/80 px-2 py-0.5 text-xs text-muted-foreground"
          >
            Updating…
          </p>
        )}
      </div>
      <FilterBar
        product={product}
        filter={filter}
        selectionStore={selectionStore}
        canClear={mode === "3d"}
      />
      {shownStrain && shownInfo && (
        <section aria-label="Colour scale">
          <ColorBar
            distribution={drawnStrain?.distribution ?? null}
            error={error}
            onRetry={retry}
            colormap={shownInfo.colormap}
            value={strainColorbar(strainSettings, shownStrain.quantity)}
            onChange={(next) => {
              setStrainColorbar(shownStrain.quantity, next)
            }}
            defaultAuto={shownInfo.defaultAuto}
            symmetric={shownInfo.signed}
            title={quantityTitle(shownStrain.quantity, shownStrain.frame)}
          />
        </section>
      )}
      {!strain && scalar && scalarColor && (
        <section aria-label="Colour scale">
          <ColorBar
            distribution={distribution}
            error={error}
            onRetry={retry}
            colormap={scalar.palette}
            reverse={scalar.reverse}
            value={scalar.colorbar}
            onChange={(colorbar) => {
              setScalar(scalarColor, { colorbar })
            }}
            defaultAuto={MAP_AUTO_RANGE}
            title={product.meta.color_label}
          />
        </section>
      )}
    </div>
  )
}

const STYLE_LABELS: Record<FilteredStyleChoice, string> = {
  show: "Show",
  dim: "Dim",
  hide: "Hide",
}

/** Use as selection's tooltip while a step that is on has no values. */
export const INCOMPLETE_FILTER = "Waiting for every step's field values"

/**
 * The bar under the plot: how the records the filter and the clip leave out are drawn, how many
 * are kept, and "Use as selection" (the kept records' patterns become the linked selection, as a
 * box selection does: the pole figure and the selection statistics read it; off while the filter
 * is not complete). The 3D view has no selection tools of its own, so the bar clears the selection
 * there (`canClear`).
 */
export function FilterBar({
  product,
  filter,
  selectionStore,
  canClear,
}: {
  product: MapProduct
  filter: MapFilter | null
  selectionStore: SelectionStore
  canClear: boolean
}) {
  const style = useIndexingViewerStore((state) => state.map.filteredStyle)
  const setMap = useIndexingViewerStore((state) => state.setMap)
  const selection = useLinkedSelection(selectionStore)
  const total = product.length
  const kept = filter?.active ? filter.result.kept : total
  const keep = filter?.active ? filter.result.keep : null
  // While a step that is on has no values yet (or its read failed), the kept records are not the
  // steps' answer: they cannot become the selection.
  const complete = !filter?.active || filter.result.complete
  // The kept records' patterns: frame-only records have none, so the button is off without one.
  const pairs = useMemo(
    () => (keep ? keptPairs(product, keep) : []),
    [product, keep]
  )
  return (
    <div
      role="group"
      aria-label="Filter"
      className={cn(
        surface,
        "flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-1.5 text-sm"
      )}
    >
      <span className="text-muted-foreground">Filtered out</span>
      <ToggleGroup
        aria-label="Filtered out"
        variant="outline"
        size="sm"
        spacing={0}
        value={[style]}
        onValueChange={(value) => {
          const next = value[0] as FilteredStyleChoice | undefined
          if (next && FILTERED_STYLES.includes(next))
            setMap({ filteredStyle: next })
        }}
      >
        {FILTERED_STYLES.map((value) => (
          <ToggleGroupItem
            key={value}
            value={value}
            className={cn("h-7 px-2.5 text-xs", PRESSED)}
          >
            {STYLE_LABELS[value]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <span role="status" className="tabular-nums">
        {formatCount(kept)} of {formatCount(total)} kept
      </span>
      <span className="ml-auto flex items-center gap-2">
        {canClear && selection.keys.size > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              selectionStore.clear()
            }}
          >
            Clear selection
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={pairs.length === 0 || !complete}
          title={complete ? undefined : INCOMPLETE_FILTER}
          onClick={() => {
            selectionStore.select(pairs)
          }}
        >
          Use as selection
        </Button>
      </span>
    </div>
  )
}

/**
 * The hover readout: the record's step, frame and pattern, and its colour value (from the product,
 * or its strain fit's: "not refined" without one, with the fit's flags).
 */
function PointReadout({
  product,
  strain,
  index,
  coordinates,
}: {
  product: MapProduct
  strain: StrainColoring | null
  index: number
  /** Add the point's x and y. */
  coordinates: boolean
}) {
  const pattern = product.patternIndex[index] ?? -1
  const [xLabel = "x", yLabel = "y"] = product.meta.axis_labels
  const rows: [string, string][] = [
    ["Step", String(product.step[index])],
    ["Frame", String(product.frameId[index])],
    ["Pattern", pattern < 0 ? "none" : String(pattern)],
  ]
  if (strain) {
    const fit = strain.join.fitIndexByRecord[index] ?? -1
    rows.push([
      quantityTitle(strain.quantity, strain.frame),
      fit < 0
        ? "not refined"
        : formatSignificant(strain.join.values[index] ?? NaN),
    ])
    if (fit >= 0 && strain.map.trim_skipped[fit])
      rows.push(["", "trim skipped"])
    if (fit >= 0 && !strain.map.converged[fit]) rows.push(["", "not converged"])
  } else if (product.colors.kind === "scalar") {
    rows.push([
      product.meta.color_label,
      formatSignificant(product.colors.values[index] ?? NaN),
    ])
  } else if (!product.indexed[index]) {
    rows.push(["", "not indexed"])
  }
  if (coordinates) {
    rows.push([xLabel, formatSignificant(product.x[index] ?? NaN)])
    rows.push([yLabel, formatSignificant(product.y[index] ?? NaN)])
  }
  return (
    <dl className="grid grid-cols-[auto_auto] gap-x-2 font-mono tabular-nums">
      {rows.map(([name, value], i) => (
        <div key={`${name}${String(i)}`} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
