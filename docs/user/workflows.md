# Workflows

Short how-tos for the 3DMN Portal.

## Import scans

1. Open **Menu → Import Scans**.
2. Choose the scan log: **Browse Server Logs** (it opens at the beamline's scan-log folder), or **Upload from
   Computer**.
3. The Scans table lists every scan in the log with its status: New, Exists, Duplicate or Invalid. Only New scans
   can be selected.
4. Check the scans to import, or use **Quick Select**: a scan ID ("Scan ID greater than", then its **Select**) or
   a date ("Created at or after", then its **Select**).
5. Fill in the **Catalog Defaults** if you want them: Aperture, Sample Name, Filename Prefix, the files' folder and
   Notes. They apply to every imported scan.
6. Click **Import Selected**. The summary and each row's status show what was imported.

The scans then appear on the Scans page. A scan's own page lets you edit its catalog (Catalog tab) and add a note
(Scan Info tab).

## Run a wire reconstruction

1. On **Scans**, check the scan and click **New Recon**. (Or open **Menu → New Wire Reconstruction** and pick the
   scan under Source.)
2. The form fills the data fields from the scan: Folder Path, Filename and Output Path.
3. **Find Matching Files** suggests the folder's filename templates; **Find Indices** fills the indices of the
   matching files.
4. Set the parameters. **Restore Default** resets a section.
5. Choose **Run on** (APS, or ALCF when it is set up). Run on, **Validate** and **Submit** are beside the page's
   title, with the validation summary under them; on a wide window they stay in view while you scroll.
6. The form checks your values as you type; **Validate** checks them at once. Fix the red errors; read the amber
   warnings.
7. Click **Submit**, and confirm if there are warnings. The new run's page (R…) opens; if the run could not be
   queued, the form says why and links to the run and its job.

To repeat a run with its values: on **Reconstructions**, check the run and click **New Wire Recon** (a clone).

## Index a scan or a reconstruction

**A scan:** on **Scans**, check the scan and click **New Index**. The Source is Scan, and the form fills Folder Path,
Filename and Output Path from it.

**A reconstruction:** on **Reconstructions**, check the wire run and click **New Index**. The Source is
Reconstruction: the input is its `scan.h5`, with every depth (leave the depth range blank) or the depths you type.
On a scan's page, the Reconstructions card does the same.

Then set the parameters, choose **Run on**, and **Submit**, as for a reconstruction. The new run is I….

**Clone a run, or clone it onto another scan:**

1. On **Indexations**, check the run and click **New Index**. (Or set the form's Source to **Clone** and pick the
   run.) Its parameters are copied; the author and notes start blank.
2. To use them on another scan, switch the Source to **Scan** and pick that scan. The data fields take the new
   scan's paths; the parameters stay.
3. **Submit**.

### Index with LaueMatching

**New Indexation** opens on LaueGo; the switch beside the title changes the form to LaueMatching. The source, file paths,
geometry, crystal, author and notes stay when you switch. LaueMatching compares each frame with a precomputed database
of 100 million orientations, so it can find several grains in one frame.

- **Forward Cache** lists the caches that exactly fit the form's geometry, crystal, energies and spot count. If none
  fits, choose **New…** and give it a name. The first frame then builds it, which takes minutes: the run shows Running
  at 0 until it is done. Later runs with the same values reuse it.
- Frames must be the full detector, unbinned; any other frame fails on its own and the rest continue.
- The geometry has no depth term: frames more than about 100 µm from depth 0 have spots displaced by about half a
  pixel or more, and the portal warns about them.
- Raw frames use your **Background File**, or the median of the run's first frame. Reconstructed frames use none.
- **Run on: Pioneer GPU** (when it is set up) indexes on the APS cluster's GPU queue. Choose a matching cache, or
  **New…**: the portal builds it locally before submitting the GPU run, when both targets share a cache folder.
  Stop during cache creation cancels the run before any GPU job is submitted. Its frames must be on the beamline's shared storage;
  a geometry, crystal, mask or background file elsewhere is copied into the run when it is submitted. A large run
  continues over several of the queue's one-hour allocations as one run: between them it shows Running, "Waiting for
  next PBS allocation", its frame count never goes back, and each frame is indexed once. After **Stop** no further
  frame is indexed: the frames done are merged (on a CPU queue, "Stopping: waiting to merge", when no allocation is
  running) and the run ends Cancelled with them. When the cluster fails the run instead (an allocation lost or
  refused), it ends Failed with the reason; the frames done are kept, and an operator can merge them for you.

In the results, **Quality** replaces Goodness for these runs. It is `NMatches × √Intensity`, so do not compare it with a
LaueGo run's Goodness. RMS error is empty, because LaueMatching records only predicted spot positions. Peaks are
connected groups of pixels, without a fitted shape, and a predicted spot with no peak within 5 pixels is left out of the
peak tables. The run folder's `laue_matching.h5` keeps every orientation and spot as the indexer wrote them.

## Calibrate a detector

**Menu → Calibration** fits a detector's rotation and translation (the R and P of the geometry file) to one frame of a
calibration crystal, as LaueGo's calibration in Igor does, and saves a new geometry file. The other analysis programs
read that file. The portal keeps no record of a calibration: what you enter stays in this browser until you choose
another frame.

1. **Inputs.** Choose the **Frame** of the calibration crystal and its **Crystal** file (`Si.xml` for the Si standard).
   **Starting geometry** is the newest file of the shared geometry folder; change it if needed. The card shows the
   frame's detector (by the ID the frame records) and whether the sample rotation is fitted: it is for detector 0, and
   held fixed for a side detector.
2. **Peaks.** Peak search runs with the New Indexation form's defaults (**Peak search** to change them). Choose **Add
   peak** and click near a spot to fit and add it, or **Remove peak** and click a peak to drop it.
3. **Index.** The peaks are indexed with the starting geometry. **Surface reflection** shows the {001} reflection
   nearest the standard's expected surface normal (45° between the incident beam and the beam to detector 0): it
   should lie between the incident and exit beams, within 3° of the normal. **Check orientation** means it does not:
   check the crystal file and the starting geometry before you refine.
4. **Energies.** In **Reflections**, type the measured energy (keV) of at least one reflection for detector 0, and where
   it was measured (a scan). The energy belongs to one harmonic: if it is far from **Calculated**, the field is marked;
   choose the harmonic it belongs to in the **hkl** list (008 instead of 004).
5. **Refine.** The card shows the refined R and P, their change and standard error, the RMS pixel and energy errors,
   and the surface check of the refined orientation; **ΔE** and **Δ** in **Reflections** are each reflection's errors.
   The circles on the frame are the refined detector's predicted positions, red or blue by their energy error.
   **Match Again** indexes the peaks with the refined detector, which can index more of them; then refine again.
   A side detector uses the sample rotation of the last detector-0 calibration in this browser, or else of its own
   indexing.
6. **Save.** Edit the **Note** if needed (at most 99 characters, without `<`, `>` or `&`) and **Save**: the portal fits
   again from the same inputs and writes the starting geometry file, with the refined detector, into **Folder** (the
   shared geometry folder unless you choose another inside the file roots) as **File name** (`geoN_<date>_<time>.xml`
   when left empty). An existing file is never replaced, and Save is refused if the frame, geometry or crystal file
   changed since the fit. Only that detector's R, P, measurement time and note change, with the file's write
   time and a note naming the frame; the other detectors, the wire and the sample are copied unchanged.

The standard errors come from the fit's scatter with LaueGo's weights; they are not a measured uncertainty. The fit has
been checked against Igor's own test data and its error function, but not yet against a calibration made in Igor.

## Inspect results

**Indexing results:** open an I… link (Indexations, a scan's page, or the job page).

- **Parameters:** the run's values, in the create form's sections and order.
- **Color Map:** the map in 8 colour modes, or coloured by a strain run ([Refine strain](#refine-strain)), in 2D or
  3D. The strip above it switches 2D and 3D and chooses the axes,
  the marker size and the colour of non-indexed points; 2D and 3D keep their own axes. By default the 2D view plots X
  motor against H, and the 3D view X lab, Y lab and Z lab, or X motor, Y motor and Z motor when the results have no
  depths (so no Z lab). The colour mode, its settings and its legend are on the left, with the clicked point's
  details below them. Hover over a point for its values; click it for its details. Adjust the colours on the
  colorbar: drag its handles, double-click a value to type it. In 3D the second axis is up (with the lab axes, Y up
  and the beam to the right); the buttons in the plot's corner reset the view or look along each axis, and
  **⊥ surface** along the sample-surface normal F (F = (−Y + Z)/√2, as lauelab defines it) when Y and Z are plotted.
- **Clip & Filter** (the panel beside the Color Map): a **Clip** keeps the records within half its thickness of a
  plane (Slab) or on the side its normal points to (Half-space), or the others with **Invert**. Its normal is a
  plotted axis, or H or F where the plotted axes make them; set its position with the slider or type it in µm. A
  **Filter step** keeps the records whose field (goodness, RMS error, indexed peaks, patterns, peaks, or any axis) is at
  least, at most or within the values typed; once a value is typed, a record without that field's value (a frame
  without a pattern has no goodness) is left out, and a step with no value keeps every record. Each step shows how many records remain after it and the steps above; the clip applies after the steps.
  The bar under the plot shows the records left out (**Show**), faint under the kept ones (**Dim**) or not at all
  (**Hide**), and how many are kept; with Dim or Hide only the kept records answer hover, click and a box or lasso.
  **Use as selection** makes the kept records' patterns the selection, as a box selection does, so the Pole Figure
  and its statistics show them; in 3D, **Clear selection** beside it clears it. The steps and the clip apply in 2D and 3D alike, are kept
  with your settings and go into **Copy link to this view**.
- **Crystal** (the second tab of that panel): the clicked point's unit cell in beamline coordinates (X, Y up, Z
  along the beam), drawn from its pattern's reciprocal lattice (a\*, b\*, c\*). Orientation indexing keeps the
  crystal's nominal cell, so the box is that cell, oriented as indexed; the tab shows a **Nominal** row beside a, b,
  c and α, β, γ only when the results hold a refined lattice that differs from it. Drag to turn the view about the
  shared origin of a, b, c, which stays in the middle; double-click to reset it. The view stays when you click
  another point, so you can compare orientations. **Beam** draws the beam's direction (+Z) through that origin.
  **Follow map** turns the cell with the 3D map's camera (only with X lab, Y lab and Z lab plotted, in that order).
  **Rotation** is the rotation from the crystal's reference cell (c along Z, b in the YZ plane) about a lab axis; for
  a cubic or hexagonal crystal it is the smallest of its equivalent rotations, as in the Pole Figure's
  misorientation, and a, b, c are labelled to match. **Beam ∥** and **Up ∥** are the crystal directions along the
  beam and up. A step with several patterns offers each one. **Strain**, the third tab, shows a strain run's fits
  ([Refine strain](#refine-strain)). A click on a point keeps whichever tab is open. Collapse the panel to a strip with
  the arrow; the portal keeps your choice.
- **Pole Figure:** set the HKL and click **Update**. Click a pole to centre the colours on it; draw a lasso or box
  to see the misorientation statistics, highlighted on the map.
- **Detector View:** a step's detector image with its overlays (detected, indexed, simulated peaks, hkl labels).
  Previous and Next move through the steps.
- **Peaks** and **Patterns:** the tables, filtered and sorted on the server.
- **Strain:** the run's strain runs and the form for a new one ([Refine strain](#refine-strain)).
- The scope bar above the tabs limits what is shown (pattern 0 only, a minimum number of peaks).
- If the run has only an Output XML, the bar above offers to convert it to `output.h5`; if its folder has several
  XML files, choose one there.

**Wire reconstruction results:** open an R… link.

- **Points:** check a complete point to view it.
- **Depth View:** move through the depths with the slider, or Previous and Next. Zoom with the mouse; the zoom
  stays when you change depth.
- **ROI Inspector:** choose the reference image and the ROI size, then click the image to add ROIs. The traces show
  each ROI along the depth. Delete an ROI from the list.

Both viewers keep your settings in this browser. **Copy link to this view** copies a link that opens exactly what
you see.

## Refine strain

The indexing viewer's **Strain** tab refines the deviatoric strain of an indexing run's patterns from its `output.h5`
(lauelab's fit, normalized to the reference volume; hydrostatic strain is not part of it). Each strain run `S<id>`
writes `strain/S<id>/strain.h5` inside the indexing run's output directory and keeps its form there.

1. **New Strain** opens the form (it is open while the run has no strain run). **Coordinates** is the frame of the
   stored tensor; every file also stores the beamline and crystal ones. **Patterns:** Best fits the first pattern of
   each frame, All every pattern. **Residual cutoff (°)** (0.5) leaves out of the reported fit the reflections whose
   residual, in the fit to all of them, exceeds it; blank keeps every reflection. **Min reflections** (5): when the
   cutoff would leave fewer, the fit keeps all of them and is marked **Trim skipped**. **Fit mask** marks the fitted
   cell parameters (a, b, α, β, γ by default): at least one, and at least one of a, b, c held. **Overrides:** a
   reference cell (six numbers: a, b, c in nm, α, β, γ in degrees, the angles making a cell: each below 180° and the
   sum of the other two, together below 360°) instead of the crystal file's, a geometry file
   instead of the one the results embed, a crystal file instead of the indexing run's.
2. The form is checked after each change: **Fits** is the number of patterns a run would fit, with the errors and
   warnings (LaueMatching results get one: their peaks are centroids, not fitted shapes). **Run Strain** is off while
   the check runs and while the form has errors.
3. **Refine 1** fits one step and pattern now with the form's values (and a **Depth (µm)** for this fit alone; a run
   uses each frame's stored depth) and shows its details beside the form. Nothing is stored.
4. **Run Strain** queues the run. The worker runs one strain run at a time, beside the batch run; a live session holds
   it (**Held**). The **Strain Runs** table lists the runs, newest first: their status, settings (patterns, cutoff,
   fit mask, coordinates), converged and total fits, median von Mises strain and job. During a run, the **Fits** column,
   Run Monitor and job page show progress in processed patterns, then **Finishing results** during the save.
   **Stop Run** stops a queued or running one; **View on Color Map** opens a finished one.

A finished run's fits colour the **Color Map**: under **Color**, switch the source from **Indexing** to **Strain**
(possible once a run has finished; **Indexing** returns to the mode you had, also after a visit to the Strain tab).
Choose the **Run** (`S<id>` and its label; the URL and **Copy link to this view** name it), the **Quantity**: von Mises and maximum shear, the principal strains (ε₁ ≥ ε₂ ≥ ε₃), the tensor components (in
the **Beamline**, **Crystal** or **Sample** **Frame**) or the fit quality (RMS of the kept and of all reflections, kept
reflections, trim skipped). **Manage…** opens the Strain tab. Strain is shown in ×10⁻³. Each record of the map takes
the fit of its step and pattern; a record without one is drawn as not indexed, and its readout says **not refined**.
Signed quantities use a blue–white–red scale centred on 0 while the range is automatic (5–95 % by default), always on
the linear scale (Log, Square root and Gamma would move 0 off the white middle); a range you set applies as given. A
tensor component's colorbar names the frame of the map drawn. The axes, 2D and 3D, **Clip & Filter**, the bar under the plot and the selection shared with
the Pole Figure work as for any colour mode.

With a finished run, **Clip & Filter**'s filter steps also take the run's fields, in any colour mode (Cubic IPF kept to
the fits with RMS Kept ≤ 0.05°, say): **Strain quality** (RMS Kept and RMS All in degrees, Kept Reflections, Condition
Number, and Trim Skipped and Converged as 0 or 1), **Strain** (Von Mises, Max Shear, ε₁, ε₂, ε₃) and **Strain tensor**
(εxx to εyz in the **Frame** chosen under **Color**, named in the step, as in εxy (Crystal)). Strain is typed and shown
in ×10⁻³, as on the colorbar. A record without a fit has none of these values. A line above the steps names the run
the fields come from: in the Strain colour, the run shown when it is finished; beside an Indexing colour, that run when
it is finished, else the newest finished run. While a strain step is on, the URL names that run (a run the indexing run
does not have is replaced). **Add step** in the Strain colour starts with RMS Kept. A step whose fields are not there
yet (loading, another frame loading, no finished run) applies to nothing: its count is —, and **Use as selection** stays
off until every step that is on applies. A fields read that failed shows its error above the steps, with **Retry**.

The side panel's **Strain** tab shows the run's counts and medians (beside any colour; the URL then names the run too)
and, for a clicked point, its fit: its status, its
strains, its tensor and its reflections. **Δθ₀** is the residual in the fit to all reflections, which the cutoff
compares, **Δθ** the residual in the reported fit, and each reflection is **Kept** or **Trimmed**. A step with several
fits (overlapping grains at one position) offers each pattern; the pattern chosen is kept in the URL and in a copied
link. While the scope shows pattern 0 only, the tab says how
many of the run's fits the map shows; **Load all patterns** turns that scope off.

In the Run Monitor, on the job page and on the status page, `S<id>` opens the run's Strain tab; the job page's
`strain` file opens the Color Map coloured by the run.

## Run a live session

Open **Live** in the navbar (it shows only while live processing is on; below 1024 px it is the Menu's first item).
One live session runs at a time: its runs process each new file as it arrives, on this host. While it runs, no local
batch run or conversion starts: a batch run running at Start is stopped ("stopped for a live run", Cancelled; re-run
it by Clone), and queued ones wait until the session has ended.

1. **Scan:** pick the **Source**: a DM DAQ from the list (it fills **Folder** with where the DAQ writes; its From and
   To folders show beside it; the list leaves out a DAQ whose option, its experiment and the last two folders of its
   data folder, has `logs` or `current` in it, as the setting `[live] daq_name_exclude` says), or **Notifications**,
   where an acquisition hook runs `laueportal live notify <job ID> <file> --complete` for each finished file. Enter
   **Scan Number**, **Author**, **Folder** (where the files arrive; with a DAQ it may not exist yet, a warning: the
   DAQ creates it when it writes), **Filename Template** (one `%d`, each file's number; empty: every file whose name
   ends `.h5`, its number the last number in its name, so `Si_12_3.h5` is 3 and `Si_2_dark.h5` is 2; a `.h5` file
   without a number is not taken, and the run's arrival status on this page says so, for a DAQ and for
   notifications) and **Output Folder** (the session's runs go in it as `rec_<ID>` and `index_<ID>`; Start creates it
   when it does not exist; one that holds anything but earlier sessions' `rec_<ID>` and `index_<ID>` folders is a
   warning).

   **Output Folder** follows **Folder** until you edit it: a Folder whose path has a `data` folder gives the same path
   with the last `data` replaced by `analysis` (`/x/exp/data/scan_12` gives `/x/exp/analysis/scan_12`); a Folder
   without one, or an empty one, gives the configured default. The button beside it, **From data folder**, sets it
   from the Folder again after you edited it. A form filled from the last session keeps following when that
   session's Output Folder was the one its Folder gave; one set by hand stays until you press the button.
2. Switch on **Reconstruction**, **Indexing**, or both. Both: the indexing run indexes each reconstructed point as it
   completes (set its **Depth Indices**; a reconstruction of more than 100,000 depths cannot be followed: its
   indexing fails at the first point, and the reconstruction goes on); Indexing alone indexes each raw frame. Set
   their parameters as on the create forms; Indexing has its **Output XML**.
3. **Validate** checks the form (the DAQ is checked with DM at Start), then **Start**. The form turns read-only and
   the header shows the session: its state, each run with its link and its job's, the files **Arrived**, **Done** and
   **Failed**, and the arrival status (a DAQ's catalog: its last check or why files are not taken yet; a file
   without a number).
4. **Stop** (it asks first) takes no new file and finishes those taken; the session shows **Stopping** until it ends
   (with both runs, the indexing finishes the last reconstructed points after the reconstruction has ended). Once it
   has ended, every run **Finished**, **Cancelled** (when nothing arrived) or ended by **Stop now**, the page shows no
   session (**Idle**): its runs are in the Run Monitor and on their job pages. A session that ends without a Stop, or
   with a run **Failed** otherwise (a file failed, the worker stopped, the indexing could not follow), stays shown with
   its state until the next Start. There is no Resume: the form then holds the ended session's values (author and
   notes reset unless you typed them), checked again, so **Start** begins the next session from them.
5. While the session is **Stopping**, **Stop** becomes **Stop now** (it asks first): every run still open stops, and
   a run already stopping is ended at once, **Failed** in the Run Monitor, keeping what it published; once every run
   has ended the page shows no session, as after Stop (unless a file of that run had failed). Use it when Stopping
   does not end: hover **Stopping** to see what the session waits for (a reconstructed point the indexing that follows
   it cannot read).

A restart of the portal's worker (an upgrade, a change of its settings) ends an open session: its runs end **Failed**,
with what they published kept. There is no Resume: a new session on a DAQ takes the folder's files again from its
first.

Open the runs from the header while they run: the viewers show what is done so far. Once the session has ended its
runs are ordinary runs: their results in their folders (`rec_<ID>`, `index_<ID>`, the indexing's Output XML written
at the end), in the Run Monitor, the viewers and the job pages; a batch indexing can index the reconstruction (New
Index), as any other's.

- **Wire viewer:** switch on **Follow newest point** (beside Refresh) to show each point as it completes (the last
  complete one in arrival order). Picking a point yourself turns it off.
- **Indexing viewer:** it reads the new results by itself every few seconds; the step and the view you are on stay.
- **Job page:** the **Live Run** card shows the run's **Source** (a DAQ, Notifications, or the reconstruction the
  indexing follows, linked), its **Folder** and **Filename Template** (— for none), its **Arrivals** (the files taken
  so far; the points, for the indexing that follows a reconstruction), and its arrival status when it has one: a DAQ's
  **Last Check**, **Rows Seen** and **Error**; the following indexing's **Points Read** and what it is **Waiting**
  for; a notification run's **Error**, its last file without a number. Its **Stop Run** says what a live run's stop
  does: no new files are taken; the files taken are finished. On the session's first run (the reconstruction, or an
  Indexing session's indexing) it stops the session, as the Live page's Stop does; on the indexing that follows a
  reconstruction it stops only the indexing, and the reconstruction goes on.

## Manage the queue

The Local dot shows the portal worker's state, and the Pioneer GPU queue's when that target is set up: hover for each. When ALCF is enabled, its dot opens a connectivity panel; hovering
shows a compact summary and last-check time. The panel lists DM, Globus,
APS/Eagle storage and the Crux endpoint, with the last-check time and Refresh. Amber can mean Login needed or
stale/partial checks; red means a service is unavailable or the endpoint reports offline. Checks are shared and
run at most once every five minutes, backing off after failures, so Refresh may show the same recent result.
They submit no jobs. An available endpoint does not guarantee an immediate PBS allocation or a successful computation.

Open **Run Monitor**. It lists every job, newest first, and updates by itself.

- **Stop:** check one or more queued or running jobs, click **Stop**, and confirm. A running run finishes the
  inputs in progress; the rest are recorded as not run. A remote run's stop is sent to its target. A live run takes
  no new files and finishes the files taken, as the Live page's Stop does.
- **Held:** a queued run marked **Held** waits for the live session: no other run (nor a conversion to HDF5) starts
  until the session has ended. Its job page says so too.
- **Move to Front:** check queued local jobs, click **Move to Front**, and confirm. They run next, after any live
  run; a live run cannot be moved.
- **Refresh** reloads the list at once.
- Click a job ID for its page: its details, progress, files, failed inputs and log. **Stop Run** is there too.

The status page (`/`) shows the database, the worker and its threads (the dispatcher, the reconciler and the remote
poller: OK, Late or Off), the queue with the next five runs or conversions it starts, the live slots in use (of
two: a live run takes one; while a live run is queued or running, no local batch run or conversion starts, and a
running one is stopped: a run ends Cancelled, re-run it by Clone; a conversion fails, convert again) and the strain
slot in use (of one), and the active runs.

Beside the portal's name, the navbar shows the worker's state as a link to the status page: a muted green dot while
the worker runs, a grey ring until the API answers the first check, and a tinted label when the worker or the API is
not working:

- **Worker late:** the worker has shown no sign of life for over 45 s.
- **Worker not running:** the worker is stopped; queued runs wait until it starts.
- **Worker unknown:** the database does not answer, so the worker's state cannot be read.
- **API unreachable:** the API does not answer: it is stopped or restarting, the network is down, or the check has
  had no answer for 10 s.
- **API error:** the API answers the check with an error.

Its tooltip shows the details and the time of the last answer. In a window narrower than about 800 px, a label can
drop its first word (Worker or API); the words of the state stay whole.
