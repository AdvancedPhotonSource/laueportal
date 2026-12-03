import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { useState, type ReactNode } from "react"

import type { MapFields } from "@/api"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { surface } from "@/lib/styles"
import { cn } from "@/lib/utils"
import { DEFAULT_CAMERA, type Camera, type CameraFeed } from "@/viz"
import {
  ClipFilterPanel,
  type ClipState,
  type FieldsFailure,
} from "./ClipFilterPanel"
import { CrystalPanel } from "./CrystalPanel"
import { MAP_PANELS, type MapPanel } from "./viewer-slices"
import { useIndexingViewerStore, type ScopeParams } from "./viewer-store"

const PANEL_LABELS: Record<MapPanel, string> = {
  filter: "Clip & Filter",
  cell: "Crystal",
  strain: "Strain",
}

/**
 * The Color Map's right panel: three tabs, Clip & Filter, Crystal (the clicked point's
 * orientation) and Strain (the strain run's counts and the clicked point's fit, `strain`). A click
 * on a point keeps whichever tab is open. Collapsed, it is a strip that
 * opens it again; the tab and the collapse are stored (`map.panel`, `map.cellCollapsed`).
 */
export function MapSidePanel({
  indexingId,
  step,
  patternIndex,
  axes,
  scope,
  feed,
  fields,
  fieldsFailures = [],
  clipState,
  stepCounts,
  clipCount,
  strainSource = null,
  strainMode = false,
  strain,
}: {
  indexingId: number
  step: number | undefined
  patternIndex: number | null
  axes: readonly string[]
  scope: ScopeParams
  /** The 3D map's camera, for "Follow map"; null where it cannot be followed. */
  feed: CameraFeed | null
  fields: MapFields | null
  /** The fields reads that failed, with Retry. */
  fieldsFailures?: readonly FieldsFailure[]
  clipState: ClipState
  stepCounts: readonly (number | null)[]
  clipCount: number | null
  /** The strain run whose fields the filter steps read ("S1 · grain"); null without its fields. */
  strainSource?: string | null
  /** The colour is Strain. */
  strainMode?: boolean
  /** The Strain tab's content (StrainSidePanel). */
  strain: ReactNode
}) {
  const collapsed = useIndexingViewerStore((state) => state.map.cellCollapsed)
  const panel = useIndexingViewerStore((state) => state.map.panel)
  const setMap = useIndexingViewerStore((state) => state.setMap)
  // Held here, so it stays across points, tabs and a collapse.
  const [camera, setCamera] = useState<Camera>(DEFAULT_CAMERA)

  if (collapsed) {
    return (
      <button
        type="button"
        aria-label="Show the side panel"
        title="Show the side panel"
        className={cn(
          surface,
          "flex w-full items-center gap-2 px-3 py-2 text-sm font-medium hover:bg-muted xl:h-56 xl:w-10 xl:flex-col xl:px-0 xl:py-3"
        )}
        onClick={() => {
          setMap({ cellCollapsed: false })
        }}
      >
        <ChevronLeftIcon aria-hidden className="size-4 shrink-0" />
        <span className="xl:[writing-mode:vertical-rl]">
          {PANEL_LABELS[panel]}
        </span>
      </button>
    )
  }

  return (
    <Card size="sm" role="region" aria-label="Side panel">
      <Tabs
        value={panel}
        onValueChange={(value) => {
          if (MAP_PANELS.includes(value as MapPanel))
            setMap({ panel: value as MapPanel })
        }}
        className="gap-0"
      >
        <CardHeader className="flex items-center gap-1 py-0">
          <TabsList variant="line" className="border-b-0">
            {MAP_PANELS.map((value) => (
              <TabsTrigger key={value} value={value}>
                {PANEL_LABELS[value]}
              </TabsTrigger>
            ))}
          </TabsList>
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            aria-label="Collapse the side panel"
            title="Collapse"
            onClick={() => {
              setMap({ cellCollapsed: true })
            }}
          >
            <ChevronRightIcon aria-hidden />
          </Button>
        </CardHeader>
        <CardContent className="border-t pt-3">
          {panel === "filter" ? (
            <ClipFilterPanel
              indexingId={indexingId}
              fields={fields}
              fieldsFailures={fieldsFailures}
              clipState={clipState}
              stepCounts={stepCounts}
              clipCount={clipCount}
              strainSource={strainSource}
              strainMode={strainMode}
            />
          ) : panel === "strain" ? (
            strain
          ) : (
            <CrystalPanel
              indexingId={indexingId}
              step={step}
              patternIndex={patternIndex}
              axes={axes}
              scope={scope}
              camera={camera}
              onCameraChange={setCamera}
              feed={feed}
            />
          )}
        </CardContent>
      </Tabs>
    </Card>
  )
}
