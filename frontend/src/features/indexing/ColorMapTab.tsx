import { InfoIcon } from "lucide-react"
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"

import {
  useMapFields,
  useMapProduct,
  type IndexingResultsSummary,
  type MapFields,
  type MapProduct,
} from "@/api"
import { ErrorState } from "@/components/ErrorState"
import { LoadingState } from "@/components/LoadingState"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formatCount, formatSignificant } from "@/lib/format"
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
import { normalOptions, type ClipState } from "./ClipFilterPanel"
import { ColorMapControls, ScalarPaletteControls } from "./ColorMapControls"
import { MapLegend } from "./MapLegend"
import { MapSidePanel } from "./MapSidePanel"
import { MapToolbar, PRESSED } from "./MapToolbar"
import { PointDetailsCard } from "./PointDetailsCard"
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
import type { IndexingView } from "./viewer-search"
import {
  FILTERED_STYLES,
  isScalarMode,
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
 * panel (Clip & Filter, Crystal; MapSidePanel). The map's request carries the scope
 * (useScopeParams) and only what the colour mode reads; a scalar mode's palette, reverse and range
 * recolour in the browser and never refetch it. The filter steps read the map fields product
 * (`GET …/map/fields`), fetched only while a step exists or the Clip & Filter tab is open; the
 * filter and the clip run in the browser.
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
  const scope = useScopeParams()

  const storedAxes = view.mode === "3d" ? map.axes3d : map.axes2d
  const axes = useMemo(
    () => resolveAxes(storedAxes, summary.axes, view.mode),
    [summary, storedAxes, view.mode]
  )
  const modeChoice = summary.color_modes.find(
    (mode) => mode.value === view.color
  )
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
            color: view.color,
            axes,
            map,
            pole,
            hkl: view.hkl,
            scope,
          })
        : null,
    [indexingId, view.color, view.hkl, axes, map, pole, scope]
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

  // A product is stale when the one asked for failed, cannot be asked for, or is still coming.
  // A mode that cannot be drawn leaves the last map (another mode's) on screen: the hint says so.
  const previous = shown ? " Showing the previous map." : ""
  const notice: ReactNode = unavailable ? (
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

  const [clickedPattern, setClickedPattern] = useState<number | null>(null)
  // Stable while the product is (a 304 keeps it), so a revalidation redraws nothing; the page's
  // onViewChange is a new function each render, so the latest one is read through a ref.
  const viewChange = useRef(onViewChange)
  useLayoutEffect(() => {
    viewChange.current = onViewChange
  })
  const onPointClick = useCallback(
    (index: number) => {
      if (!shown) return
      setClickedPattern(shown.patternIndex[index] ?? null)
      viewChange.current({ point: shown.step[index] })
    },
    [shown]
  )

  const steps = map.filterSteps
  const fieldsWanted =
    steps.length > 0 || (map.panel === "filter" && !map.cellCollapsed)
  const fieldsQuery = useMapFields(indexingId, scope, {
    enabled: fieldsWanted,
  })
  const fields =
    shown && fieldsMatch(fieldsQuery.data, shown) ? fieldsQuery.data : null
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
    shown && isScalarMode(shown.meta.color) ? shown.meta.color : null
  const legendColor = shown ? legendOf(shown.meta.color) : legendOf(view.color)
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
            : "xl:grid-cols-[14.5rem_minmax(0,1fr)_22rem]"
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
              legend={
                isScalarMode(view.color) ? (
                  <ScalarPaletteControls color={view.color} />
                ) : legendColor ? (
                  <MapLegend
                    indexingId={indexingId}
                    legend={legendColor}
                    caption={legendCaption(
                      shown?.meta.color ?? view.color,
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
                setClickedPattern(null)
                onViewChange({ point: undefined })
              }}
            />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          {notice}
          {shown ? (
            <MapPlot
              product={shown}
              scalarColor={scalarColor}
              mode={view.mode}
              selectionStore={selectionStore}
              updating={query.isFetching && query.data !== shown}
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
            clipState={
              filter?.clipState ??
              emptyClipState(axes ?? [], axisLabels, map.clip)
            }
            stepCounts={filter?.result.stepCounts ?? steps.map(() => null)}
            clipCount={filter?.result.clipCount ?? null}
          />
        </div>
      </div>
    </div>
  )
}

/** What the map's filter and clip make of the shown product. */
interface MapFilter {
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
  mode,
  selectionStore,
  updating,
  onPointClick,
  filter,
  feed,
}: {
  product: MapProduct
  scalarColor: ScalarMode | null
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
  const selection = useLinkedSelection(selectionStore)

  const values = product.colors.kind === "scalar" ? product.colors.values : null
  const { distribution, error, retry } = useDistribution(values)
  const range =
    (scalar && distribution
      ? resolveRange(scalar.colorbar, distribution)
      : null) ??
    product.meta.range ??
    null

  // The colour table changes only with these values: a drag recolours, nothing is fetched.
  const palette = scalar?.palette
  const reverse = scalar?.reverse ?? false
  const lo = range?.[0]
  const hi = range?.[1]
  const scaleKind = scalar?.colorbar.scale
  const gamma = scalar?.colorbar.gamma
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

  const colors = useMemo<ScatterColors | null>(() => {
    if (product.colors.kind === "rgb") {
      const { r, g, b } = product.colors
      return { kind: "rgb", r, g, b }
    }
    return lookup
      ? { kind: "lookup", values: product.colors.values, lookup }
      : null
  }, [product, lookup])
  // The orientation modes draw the records without an orientation in the not-indexed style; the
  // scalar modes the records without a value (NaN).
  const indexed = useMemo(
    () =>
      product.colors.kind === "scalar"
        ? Uint8Array.from(product.colors.values, (v) =>
            Number.isFinite(v) ? 1 : 0
          )
        : product.indexed,
    [product]
  )

  // The 3D view adds the point's x, y and z itself.
  const renderTooltip = (index: number) => (
    <PointReadout product={product} index={index} coordinates={mode !== "3d"} />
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
        {colors &&
          (mode === "3d" && product.z ? (
            <PointCloud3DView
              data={{
                x: product.x,
                y: product.y,
                z: product.z,
                colors,
                indexed,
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
                colors,
                indexed,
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
      {scalar && scalarColor && (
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

/**
 * The bar under the plot: how the records the filter and the clip leave out are drawn, how many
 * are kept, and "Use as selection" (the kept records' patterns become the linked selection, as a
 * box selection does: the pole figure and the selection statistics read it). The 3D view has no
 * selection tools of its own, so the bar clears the selection there (`canClear`).
 */
function FilterBar({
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
          disabled={pairs.length === 0}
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

/** The hover readout: the record's step, frame and pattern, and its colour value (from the product). */
function PointReadout({
  product,
  index,
  coordinates,
}: {
  product: MapProduct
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
  if (product.colors.kind === "scalar") {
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
      {rows.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
