/* story.js : scrollytelling (indépendant de app.js) */
(function () {
    "use strict";
    const $ = (s, r = document) => r.querySelector(s);
    const mock = $(".mock"), vp = $(".viewport"), world = $(".world"), frame = $(".frame");
    const encart = $(".encart", mock), steps = [...document.querySelectorAll(".step")];
    const W = 1200, H = 640;
    let current = null;

    // Position d'un élément dans le repère (non zoomé) de la maquette
    function rectIn(el) {
        let x = 0, y = 0, n = el;
        while (n && n !== mock) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
        return { x, y, w: el.offsetWidth, h: el.offsetHeight };
    }

    function setState(s) {
        const d = s.dataset;
        mock.dataset.mode = encart.dataset.mode = d.mode;
        mock.dataset.pins = d.pins;
        mock.dataset.act = d.active || "";
        mock.classList.toggle("is-routes", d.routes === "1");
        $(".m-loop", mock).classList.toggle("active", d.mode === "loop");
        $(".m-ab", mock).classList.toggle("active", d.mode === "ab");
        $(".m-env", mock).hidden = !(d.routes === "1" && d.active);
        const mExport = $(".m-export", mock);
        if (mExport) mExport.disabled = !(d.routes === "1" && d.active);
        $(".m-kcal", mock).textContent = d.active
            ? "Dépense estimée : ≈ 410 kcal (exemple)"
            : "Sélectionnez un itinéraire pour estimer votre dépense.";
        mock.querySelectorAll(".itin-btn").forEach(b => b.classList.toggle("active", b.dataset.r === d.active));
        $(".badge-n").textContent = d.page;
    }

    function zoomTo(s) {
        const target = $(s.dataset.target, mock);
        const vw = vp.clientWidth, vh = vp.clientHeight, base = vw / W;
        if (!target || !target.offsetWidth) { world.style.transform = `scale(${base})`; frame.style.opacity = 0; return; }
        const pad = 14, r = rectIn(target);
        r.x -= pad; r.y -= pad; r.w += pad * 2; r.h += pad * 2;
        const k = Math.max(base, Math.min((vw * 0.8) / r.w, (vh * 0.8) / r.h, 3.2));
        const tx = vw / 2 - (r.x + r.w / 2) * k, ty = vh / 2 - (r.y + r.h / 2) * k;
        world.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
        Object.assign(frame.style, {
            opacity: 1, left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px",
            borderWidth: Math.max(2, 3 / k) + "px", borderRadius: 12 / k + "px"
        });
    }

    function activate(s) {
        current = s;
        steps.forEach(x => x.classList.toggle("on", x === s));
        setState(s);
        // laisse la mise en page (panneau env, mode boucle) se mettre à jour avant de mesurer
        requestAnimationFrame(() => zoomTo(s));
    }

    const io = new IntersectionObserver(es => {
        es.forEach(e => { if (e.isIntersecting) activate(e.target); });
    }, { rootMargin: "-45% 0px -45% 0px" });
    steps.forEach(s => io.observe(s));
    new ResizeObserver(() => current && zoomTo(current)).observe(vp);
    activate(steps[0]);

    // ─── Liaison avec le calculateur existant (page 6) ───
    const calc = $("#page-calc"), pages = $("#pages");
    const unlock = () => { calc.inert = false; calc.removeAttribute("inert"); pages.classList.add("show-calc"); };
    unlock();
    window.addEventListener("load", () => { unlock(); setTimeout(() => { unlock(); window.dispatchEvent(new Event("resize")); }, 300); });

    $("#btn-skip-demo").addEventListener("click", () => {
        unlock();
        pages.scrollIntoView({ behavior: "smooth" });
    });

    // « Accueil » du calculateur : retour à l'intro plutôt qu'à l'ancienne page d'accueil
    document.addEventListener("click", e => {
        if (e.target.closest("#btn-home")) {
            e.stopImmediatePropagation();
            e.preventDefault();
            window.scrollTo({ top: 0, behavior: "smooth" });
        }
    }, true);

    // ─── Pop-up GIF qui suit le curseur sur la liste des itinéraires (page 1) ───
    (function () {
        const items = document.querySelectorAll(".hero-routes li[data-gif]");
        if (!items.length) return;
        const pop = document.createElement("div");
        pop.className = "hero-pop";
        const img = document.createElement("img");
        img.alt = "";
        pop.appendChild(img);
        document.body.appendChild(pop);

        const OFFSET = 18;
        function place(e) {
            const w = pop.offsetWidth, h = pop.offsetHeight;
            let x = e.clientX + OFFSET, y = e.clientY + OFFSET;
            if (x + w > window.innerWidth - 8)  x = e.clientX - OFFSET - w;   // bascule à gauche du curseur
            if (y + h > window.innerHeight - 8) y = e.clientY - OFFSET - h;   // bascule au-dessus
            pop.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
        }

        items.forEach(li => {
            new Image().src = li.dataset.gif;                  // précharge
            li.addEventListener("mouseenter", e => {
                img.src = li.dataset.gif;
                pop.classList.add("show");
                place(e);
            });
            li.addEventListener("mousemove", place);
            li.addEventListener("mouseleave", () => pop.classList.remove("show"));
        });
        window.addEventListener("scroll", () => pop.classList.remove("show"), { passive: true });
    })();
})();
