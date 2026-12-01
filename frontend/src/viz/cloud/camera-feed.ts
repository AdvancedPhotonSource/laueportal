// The 3D view's camera, for another view that follows it (the crystal orientation): a small store
// the 3D view writes on every camera change and a follower reads, so a turn re-renders only the
// follower, not the page.
import { useSyncExternalStore } from "react"

import type { CameraView } from "./scene"

export interface CameraFeed {
  set: (view: CameraView) => void
  get: () => CameraView | null
  subscribe: (listener: () => void) => () => void
}

export function createCameraFeed(): CameraFeed {
  let current: CameraView | null = null
  const listeners = new Set<() => void>()
  return {
    set: (view) => {
      current = view
      for (const listener of listeners) listener()
    },
    get: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** The feed's latest camera (null before the 3D view reports one, or without a feed). */
export function useCameraFeed(feed: CameraFeed | null): CameraView | null {
  return useSyncExternalStore(
    feed?.subscribe ?? noSubscribe,
    feed?.get ?? noView,
    noView
  )
}

const noSubscribe = () => () => undefined
const noView = () => null
