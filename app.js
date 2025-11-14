// data files - cleaned and snipped because the original was too big (140mb)
const CSV_SCATTER = "data/mvp_ai_core_scatter.csv";
const CSV_BARS    = "data/mvp_ai_jobsat_by_use.csv"; // kept for reference, but aggregation is done on the fly

// color and order
const GROUPS = ["None","Light","Heavy","Unknown"];
const COLORS = {
    None:   "#ffb86b", // orange
    Light:  "#5aa9ff", // blue
    Heavy:  "#5bd0a6", // green
    Unknown:"#9aa6c9"  // muted grey-blue
};

// global state
const state = {
    rows: [],
    enabled: new Set(GROUPS),
    brush: null,
    zx: null,
    zy: null,
    showDensity: true
};

// single global tooltip (avoid duplicates on resize)
const tooltip = d3.select("body")
    .append("div")
    .attr("class","tooltip");

// formatting helpers
const money = v => "$" + d3.format(",.0f")(v);

// view state
let s = {}; // scatter
let b = {}; // bars
let h = {}; // histogram

// =======================================
// LOAD
// =======================================
Promise.all([
    d3.csv(CSV_SCATTER, d => ({
        AI_Use: (d.AI_Use || "Unknown"),
        JobSat: +d.JobSat,
        YearsCode: +d.YearsCode,
        Comp: +d.ConvertedCompYearly,
        Country: d.Country || ""
    })),
    d3.csv(CSV_BARS, d => ({ AI_Use:d.AI_Use, JobSat:+d.JobSat }))
]).then(([rows, _barsOrNull]) => {
    rows = rows.filter(r =>
        Number.isFinite(r.JobSat) &&
        Number.isFinite(r.YearsCode) &&
        Number.isFinite(r.Comp)
    );

    state.rows = rows;

    buildLegend();
    buildScatter();
    buildBars();
    buildHist();
    updateBars(); // also updates summary, histogram, density

    // reset button wiring
    const resetBtn = document.getElementById("reset-view");
    if (resetBtn) resetBtn.addEventListener("click", resetView);

    // density toggle
    const densityBtn = document.getElementById("toggle-density");
    if (densityBtn){
        densityBtn.addEventListener("click", () => {
            state.showDensity = !state.showDensity;
            densityBtn.classList.toggle("active", state.showDensity);
            const {subset} = getCurrentSubset();
            updateDensity(subset);
        });
    }

    window.addEventListener("resize", debounce(resizeAll, 150));
});

// =========================================
// LEGEND
// =========================================
function buildLegend(){
    const el = d3.select("#legend");

    const chips = el.selectAll(".chip")
        .data(GROUPS.map(k => ({key:k, color:COLORS[k]})))
        .join("div")
        .attr("class", d => "chip" + (state.enabled.has(d.key) ? "" : " off"))
        .on("click", (ev, d) => {
            if (state.enabled.has(d.key)) {
                state.enabled.delete(d.key);
            } else {
                state.enabled.add(d.key);
            }
            d3.select(ev.currentTarget).classed("off", !state.enabled.has(d.key));
            syncLegendToDots();
            updateBars();
        });

    chips.html("");
    chips.append("span").attr("class","swatch").style("background", d => d.color);
    chips.append("span").text(d => d.key);
}

// ============================================
// SCATTER PLOT
// ============================================
function buildScatter(){
    const wrap = d3.select("#scatter");
    wrap.selectAll("svg").remove();

    const {width, height} = wrap.node().getBoundingClientRect();
    const m = {t:18, r:16, b:44, l:64};
    s.w = Math.max(300, width - m.l - m.r);
    s.h = Math.max(200, height - m.t - m.b);

    s.x = d3.scaleLog().clamp(true)
        .domain(d3.extent(state.rows, d => d.Comp))
        .nice()
        .range([0, s.w]);
    s.y = d3.scaleLinear()
        .domain(d3.extent(state.rows, d => d.YearsCode))
        .nice()
        .range([s.h, 0]);
    s.r = d3.scaleLinear().domain([1,10]).range([2.8,6]);

    s.svg = wrap.append("svg")
        .attr("role","img")
        .attr("aria-label","Scatter plot of compensation vs years of code, sized by job satisfaction");

    s.g = s.svg.append("g").attr("transform",`translate(${m.l},${m.t})`);

    // grid
    s.g.append("g").attr("class","grid")
        .call(d3.axisLeft(s.y).ticks(6).tickSize(-s.w).tickFormat(""));

    // axes
    s.g.append("g").attr("class","x axis")
        .attr("transform",`translate(0,${s.h})`)
        .call(d3.axisBottom(s.x).ticks(6, "~s"));
    s.g.append("g").attr("class","y axis")
        .call(d3.axisLeft(s.y).ticks(6));

    // axis labels
    s.g.append("text")
        .attr("x", s.w/2).attr("y", s.h+36)
        .attr("text-anchor","middle").attr("fill","#cfd8ff")
        .text("Annual compensation (USD, log scale)");
    s.g.append("text")
        .attr("transform","rotate(-90)")
        .attr("x", -s.h/2).attr("y", -46)
        .attr("text-anchor","middle").attr("fill","#cfd8ff")
        .text("Years of coding experience");

    // density contour layer (behind dots)
    s.contourG = s.g.append("g").attr("class","contour-layer");

    // zoom with filter so it doesn't fight the brush
    s.zoom = d3.zoom()
        .filter(event => {
            if (event.type === "wheel") return true;
            if (event.type === "dblclick") return false;
            const target = event.target;
            if (target && target.closest && target.closest(".brush")) {
                // dragging inside brush: don't start zoom
                return false;
            }
            return !event.ctrlKey && !event.button;
        })
        .scaleExtent([0.6, 8])
        .on("zoom", (ev) => {
            const t = ev.transform;
            const zx = t.rescaleX(s.x);
            const zy = t.rescaleY(s.y);

            s.g.selectAll(".dot")
                .attr("cx", d => zx(d.Comp))
                .attr("cy", d => zy(d.YearsCode));
            s.g.select(".x.axis").call(d3.axisBottom(zx).ticks(6, "~s"));
            s.g.select(".y.axis").call(d3.axisLeft(zy).ticks(6));

            state.zx = zx;
            state.zy = zy;

            // clear brush if we zoom
            if (state.brush) {
                s.g.select(".brush").call(s.brush.move, null);
                state.brush = null;
                syncLegendToDots();
                updateBars();
            }
        })
        .on("end", () => {
            // recompute density overlay after zoom settles
            const {subset} = getCurrentSubset();
            updateDensity(subset);
        });

    s.svg.call(s.zoom).on("dblclick.zoom", null);
    s.svg.on("dblclick", resetView);

    state.zx = s.x;
    state.zy = s.y;

    // dots: NO glow by default, only heavy-tag
    s.dots = s.g.append("g").selectAll(".dot")
        .data(state.rows)
        .join("circle")
        .attr("class", d => "dot" + (d.AI_Use === "Heavy" ? " heavy-dot" : ""))
        .attr("r", d => s.r(d.JobSat))
        .attr("cx", d => s.x(d.Comp))
        .attr("cy", d => s.y(d.YearsCode))
        .attr("fill", d => COLORS[d.AI_Use] || "#ccc");

    // tooltip
    s.dots
        .on("mouseenter", function(ev,d){
            d3.select(this).attr("stroke","#fff").attr("stroke-width",1);
            tooltip
                .style("display","block")
                .html(
                    `<b>${d.AI_Use}</b><br/>` +
                    `JobSat: ${d3.format(".2f")(d.JobSat)}<br/>` +
                    `Comp: ${money(d.Comp)}<br/>` +
                    `YearsCode: ${d.YearsCode}<br/>` +
                    `${d.Country}`
                );
        })
        .on("mousemove", ev => {
            tooltip
                .style("left",(ev.clientX+12)+"px")
                .style("top",(ev.clientY+12)+"px");
        })
        .on("mouseleave", function(){
            d3.select(this).attr("stroke",null);
            tooltip.style("display","none");
        });

    // brush
    s.brush = d3.brush()
        .extent([[0,0],[s.w,s.h]])
        .on("start brush", brushed)
        .on("end", brushEnded);

    s.g.append("g")
        .attr("class","brush")
        .call(s.brush);

    syncLegendToDots();
}

// continuous highlight while brushing
function brushed(ev){
    const sel = ev.selection;
    if (!s.dots) return;

    if (sel) {
        const [[x0,y0],[x1,y1]] = sel;

        s.dots
            .classed("hidden", d => {
                const px = state.zx(d.Comp), py = state.zy(d.YearsCode);
                const inside = px>=x0 && px<=x1 && py>=y0 && py<=y1;
                return !inside || !state.enabled.has(d.AI_Use);
            })
            .classed("glow", d => {
                const px = state.zx(d.Comp), py = state.zy(d.YearsCode);
                const inside = px>=x0 && px<=x1 && py>=y0 && py<=y1;
                // glow only on selected + enabled points
                return inside && state.enabled.has(d.AI_Use);
            });
    } else {
        syncLegendToDots();
    }
}

// called once at end of brush
function brushEnded(ev){
    state.brush = ev.selection;
    updateBars(); // also updates summary + histogram + density
}

function syncLegendToDots(){
    if (!s.dots) return;
    s.dots
        .classed("hidden", d => !state.enabled.has(d.AI_Use))
        .classed("glow", false); // clear glow when not brushing
}

// =========================================
// BARS (aggregated on the fly)
// =========================================
function buildBars(){
    const wrap = d3.select("#bars");
    wrap.selectAll("svg").remove();

    const {width, height} = wrap.node().getBoundingClientRect();
    const m = {t:18, r:20, b:46, l:56};
    b.w = Math.max(300, width - m.l - m.r);
    b.h = Math.max(180, height - m.t - m.b);

    b.x = d3.scaleBand().domain(GROUPS).range([0,b.w]).padding(0.25);
    b.y = d3.scaleLinear().domain([0,10]).nice().range([b.h,0]);

    b.svg = wrap.append("svg");
    b.g = b.svg.append("g").attr("transform",`translate(${m.l},${m.t})`);

    // axes
    b.g.append("g")
        .attr("class","x axis")
        .attr("transform",`translate(0,${b.h})`)
        .call(d3.axisBottom(b.x));
    b.g.append("g")
        .attr("class","y axis")
        .call(d3.axisLeft(b.y).ticks(6));

    // overall mean line (based on all rows)
    const overall = d3.mean(state.rows, d=>d.JobSat);
    b.g.append("line")
        .attr("class","ref")
        .attr("x1",0)
        .attr("x2",b.w)
        .attr("y1",b.y(overall))
        .attr("y2",b.y(overall));
    b.g.append("text")
        .attr("x", b.w-4)
        .attr("y", b.y(overall)-6)
        .attr("text-anchor","end")
        .attr("fill","#cfd8ff")
        .text(`Overall mean ≈ ${d3.format(".2f")(overall)}`);
}

// helper: current filtered subset (legend + brush)
function getCurrentSubset(){
    const enabledRows = state.rows.filter(d => state.enabled.has(d.AI_Use));
    let subset = enabledRows;

    if (state.brush) {
        const [[x0,y0],[x1,y1]] = state.brush;
        subset = enabledRows.filter(d => {
            const px = state.zx(d.Comp), py = state.zy(d.YearsCode);
            return px>=x0 && px<=x1 && py>=y0 && py<=y1;
        });
    }
    return {enabledRows, subset};
}

function updateBars(){
    if (!b.g) return;

    const {subset} = getCurrentSubset();

    // aggregate for bars
    const meanBy = d3.rollup(subset, v => d3.mean(v, d=>d.JobSat), d=>d.AI_Use);
    const data = GROUPS.map(k => ({AI_Use:k, JobSat: meanBy.get(k) ?? null}));

    // bars
    const bars = b.g.selectAll(".bar").data(data, d=>d.AI_Use);
    bars.join(
        enter => enter.append("rect")
            .attr("class","bar")
            .attr("x", d => b.x(d.AI_Use))
            .attr("y", b.y(0))
            .attr("width", b.x.bandwidth())
            .attr("height", 0)
            .attr("fill", d => COLORS[d.AI_Use] || "#777")
            .call(sel => sel.transition().duration(450)
                .attr("y", d => d.JobSat==null ? b.y(0) : b.y(d.JobSat))
                .attr("height", d => d.JobSat==null ? 0 : b.h - b.y(d.JobSat))),
        update => update
            .attr("fill", d => COLORS[d.AI_Use] || "#777")
            .transition().duration(450)
            .attr("x", d => b.x(d.AI_Use))
            .attr("width", b.x.bandwidth())
            .attr("y", d => d.JobSat==null ? b.y(0) : b.y(d.JobSat))
            .attr("height", d => d.JobSat==null ? 0 : b.h - b.y(d.JobSat)),
        exit => exit.transition().duration(300)
            .attr("height",0)
            .attr("y", b.y(0))
            .remove()
    );

    // numeric labels
    const labels = b.g.selectAll(".bar-label").data(data, d=>d.AI_Use);
    labels.join(
        enter => enter.append("text")
            .attr("class","bar-label")
            .attr("text-anchor","middle")
            .attr("x", d => b.x(d.AI_Use)+b.x.bandwidth()/2)
            .attr("y", b.y(0)-6)
            .text(d => d.JobSat==null ? "—" : d3.format(".2f")(d.JobSat))
            .transition().duration(450)
            .attr("y", d => d.JobSat==null ? b.y(0)-6 : b.y(d.JobSat)-6),
        update => update.transition().duration(450)
            .attr("x", d => b.x(d.AI_Use)+b.x.bandwidth()/2)
            .attr("y", d => d.JobSat==null ? b.y(0)-6 : b.y(d.JobSat)-6)
            .text(d => d.JobSat==null ? "—" : d3.format(".2f")(d.JobSat)),
        exit => exit.remove()
    );

    // update selection summary + histogram + density
    updateSummary(subset);
    updateHist(subset);
    updateDensity(subset);
}

// =========================================
// SELECTION SUMMARY CARD
// =========================================
function updateSummary(subset){
    const box = d3.select("#summary");
    if (box.empty()) return;

    const n = subset ? subset.length : 0;
    if (!n) {
        box.html(
            `Selection: <strong>0 developers</strong>. ` +
            `Use the brush on the scatterplot or legend toggles to explore subsets.`
        );
        return;
    }

    const meanJobSat = d3.mean(subset, d => d.JobSat) ?? 0;
    const meanComp   = d3.mean(subset, d => d.Comp) ?? 0;
    const meanYears  = d3.mean(subset, d => d.YearsCode) ?? 0;

    box.html(
        `Selection: <strong>${n}</strong> developers &nbsp;·&nbsp; ` +
        `Mean JobSat: <strong>${d3.format(".2f")(meanJobSat)}</strong> &nbsp;·&nbsp; ` +
        `Mean compensation: <strong>${money(meanComp)}</strong> &nbsp;·&nbsp; ` +
        `Mean years coding: <strong>${d3.format(".1f")(meanYears)}</strong>`
    );
}

// =========================================
// HISTOGRAM (JobSat distribution)
// =========================================
function buildHist(){
    const wrap = d3.select("#hist");
    if (wrap.empty()) return;

    wrap.selectAll("svg").remove();

    const {width, height} = wrap.node().getBoundingClientRect();
    const m = {t:18, r:16, b:36, l:44};
    h.w = Math.max(260, width - m.l - m.r);
    h.h = Math.max(160, height - m.t - m.b);

    h.x = d3.scaleLinear().domain([0,10]).nice().range([0,h.w]);
    h.y = d3.scaleLinear().range([h.h,0]);

    h.svg = wrap.append("svg");
    h.g = h.svg.append("g").attr("transform",`translate(${m.l},${m.t})`);

    // axes
    h.g.append("g")
        .attr("class","x axis")
        .attr("transform",`translate(0,${h.h})`)
        .call(d3.axisBottom(h.x).ticks(10));
    h.g.append("g")
        .attr("class","y axis");

    // axis labels
    h.g.append("text")
        .attr("x", h.w/2).attr("y", h.h+28)
        .attr("text-anchor","middle").attr("fill","#cfd8ff")
        .text("Job satisfaction (1–10)");

    h.g.append("text")
        .attr("transform","rotate(-90)")
        .attr("x", -h.h/2).attr("y", -32)
        .attr("text-anchor","middle").attr("fill","#cfd8ff")
        .text("Count of developers");

    // bin generator (fixed domain)
    h.binGenerator = d3.bin()
        .domain(h.x.domain())
        .value(d => d.JobSat)
        .thresholds(h.x.ticks(10));
}

function updateHist(subset){
    if (!h.g || !h.binGenerator) return;

    const data = subset && subset.length ? subset : [];
    const bins = h.binGenerator(data);
    const maxCount = d3.max(bins, d => d.length) || 1;

    h.y.domain([0,maxCount]).nice();
    h.g.select(".y.axis")
        .transition().duration(400)
        .call(d3.axisLeft(h.y).ticks(4));

    const bars = h.g.selectAll("rect.histbar").data(bins, d => d.x0);

    bars.join(
        enter => enter.append("rect")
            .attr("class","histbar")
            .attr("x", d => h.x(d.x0) + 1)
            .attr("width", d => Math.max(0, h.x(d.x1) - h.x(d.x0) - 2))
            .attr("y", h.y(0))
            .attr("height", 0)
            .call(sel => sel.transition().duration(450)
                .attr("y", d => h.y(d.length))
                .attr("height", d => h.h - h.y(d.length))),
        update => update
            .transition().duration(450)
            .attr("x", d => h.x(d.x0) + 1)
            .attr("width", d => Math.max(0, h.x(d.x1) - h.x(d.x0) - 2))
            .attr("y", d => h.y(d.length))
            .attr("height", d => h.h - h.y(d.length)),
        exit => exit.transition().duration(300)
            .attr("height",0)
            .attr("y", h.y(0))
            .remove()
    );
}

// =========================================
// DENSITY CONTOUR OVERLAY
// =========================================
function updateDensity(subset){
    if (!s.contourG) return;

    // clear everything if disabled or empty subset
    if (!state.showDensity || !subset || subset.length === 0){
        s.contourG.selectAll("path").remove();
        return;
    }

    // use contourDensity in current zoom space
    const density = d3.contourDensity()
        .x(d => state.zx(d.Comp))
        .y(d => state.zy(d.YearsCode))
        .size([s.w, s.h])
        .bandwidth(40);

    const contours = density(subset);
    const maxVal = d3.max(contours, d => d.value) || 1;

    const paths = s.contourG.selectAll("path").data(contours);
    paths.join(
        enter => enter.append("path")
            .attr("d", d3.geoPath())
            .attr("fill", "#5aa9ff")
            .attr("opacity", d => 0.05 + 0.4 * (d.value / maxVal)),
        update => update
            .attr("d", d3.geoPath())
            .attr("opacity", d => 0.05 + 0.4 * (d.value / maxVal)),
        exit => exit.remove()
    );
}

// =========================================
// UTILITIES
// =========================================
function resetView(){
    if (!s.svg || !s.zoom) return;

    s.svg.transition().duration(400)
        .call(s.zoom.transform, d3.zoomIdentity);

    state.zx = s.x;
    state.zy = s.y;

    if (s.g && s.brush) {
        s.g.select(".brush").call(s.brush.move, null);
    }
    state.brush = null;

    syncLegendToDots();

    const {subset} = getCurrentSubset();
    updateBars(); // also calls updateSummary + updateHist + updateDensity
}

function resizeAll(){
    buildScatter();
    buildBars();
    buildHist();
    updateBars();
}

function debounce(fn, ms){
    let t;
    return (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn.apply(this,args), ms);
    };
}
