import { describe, expect, it } from "vitest"

import {
  searchPatch,
  validateIndexingSearch,
  viewOf,
  type IndexingView,
} from "./viewer-search"

describe("the indexing viewer's URL", () => {
  it("keeps every coarse value the URL gives that is not a default", () => {
    expect(
      validateIndexingSearch({
        tab: "detector",
        step: "12",
        color: "goodness",
        view: "3d",
        hkl: "1,-1,0",
        point: "7",
        pattern: "1",
        strain: "3",
        link: "eJyrVg",
      })
    ).toEqual({
      tab: "detector",
      step: 12,
      color: "goodness",
      view: "3d",
      hkl: "1-10",
      point: 7,
      pattern: 1,
      strain: 3,
      link: "eJyrVg",
    })
  })

  it("drops defaults and invalid values silently, and shows the defaults", () => {
    const search = validateIndexingSearch({
      tab: "plot",
      step: "-1",
      color: "cubic_ipf",
      view: "2d",
      hkl: "000",
      point: "x",
      pattern: "2",
      strain: "S3",
      link: "",
      other: "kept by the router, not by the viewer",
    })
    expect(search).toEqual({
      tab: undefined,
      step: undefined,
      color: undefined,
      view: undefined,
      hkl: undefined,
      point: undefined,
      pattern: undefined,
      strain: undefined,
      link: undefined,
    })
    // `view` is exactly `3d` (no packed link, no other case)
    expect(validateIndexingSearch({ view: "3D" }).view).toBeUndefined()
    expect(viewOf(search)).toEqual({
      tab: "params",
      step: undefined,
      color: "cubic_ipf",
      mode: "2d",
      hkl: [1, 0, 0],
      point: undefined,
      pattern: undefined,
      strain: undefined,
    })
  })

  it("writes a change without its defaults (the summary's default step included)", () => {
    const change: IndexingView = {
      tab: "params",
      step: 3,
      color: "cubic_ipf",
      mode: "2d",
      hkl: [1, 0, 0],
      point: undefined,
      pattern: undefined,
      strain: undefined,
    }
    expect(searchPatch(change, 3)).toEqual({
      tab: undefined,
      step: undefined,
      color: undefined,
      view: undefined,
      hkl: undefined,
      point: undefined,
      pattern: undefined,
      strain: undefined,
    })
    expect(
      searchPatch({ tab: "pole", step: 4, mode: "3d", hkl: [1, 1, 10] }, 3)
    ).toEqual({ tab: "pole", step: 4, view: "3d", hkl: "1,1,10" })
  })

  it("takes strain as a colour, with the strain run shown", () => {
    const search = validateIndexingSearch({
      tab: "map",
      color: "strain",
      strain: "5",
    })
    expect(search).toMatchObject({ tab: "map", color: "strain", strain: 5 })
    expect(viewOf(search)).toMatchObject({ color: "strain", strain: 5 })
    expect(searchPatch({ color: "strain", strain: 5 })).toEqual({
      color: "strain",
      strain: 5,
    })
    // Back to the default colour: the URL drops it.
    expect(searchPatch({ color: "cubic_ipf" })).toEqual({ color: undefined })
    expect(validateIndexingSearch({ color: "Strain" }).color).toBeUndefined()
  })

  it("keeps a point's pattern, drops it with its point or without one", () => {
    expect(validateIndexingSearch({ point: "4", pattern: "1" })).toMatchObject({
      point: 4,
      pattern: 1,
    })
    expect(
      viewOf(validateIndexingSearch({ point: "4", pattern: "1" }))
    ).toMatchObject({ point: 4, pattern: 1 })
    expect(
      validateIndexingSearch({ point: "4", pattern: "-1" }).pattern
    ).toBeUndefined()
    expect(
      validateIndexingSearch({ point: "4", pattern: "p1" }).pattern
    ).toBeUndefined()
    // A pattern without its point means nothing.
    expect(validateIndexingSearch({ pattern: "1" }).pattern).toBeUndefined()
    expect(searchPatch({ point: 4, pattern: 1 })).toEqual({
      point: 4,
      pattern: 1,
    })
    expect(searchPatch({ pattern: 0 })).toEqual({ pattern: 0 })
    // Another point, or none, drops the pattern.
    expect(searchPatch({ point: 5 })).toEqual({ point: 5, pattern: undefined })
    expect(searchPatch({ point: undefined })).toEqual({
      point: undefined,
      pattern: undefined,
    })
  })
})
