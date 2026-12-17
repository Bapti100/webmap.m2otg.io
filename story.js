/* story.js : page de présentation, accès au calculateur et tutoriel guidé (indépendant de app.js) */
(function () {
    "use strict";
    const $ = (s, r = document) => r.querySelector(s);
    const calc = $("#page-calc"), pages = $("#pages");

    // ─── Liaison avec le calculateur (dernière page) ───
    const unlock = () => { calc.inert = false; calc.removeAttribute("inert"); pages.classList.add("show-calc"); };
    unlock();
    window.addEventListener("load", () => { unlock(); setTimeout(() => { unlock(); window.dispatchEvent(new Event("resize")); }, 300); });

    let lockTimer = null, returningHome = false;

    function lockCalc() {
        clearTimeout(lockTimer);
        if (returningHome || document.documentElement.classList.contains("calc-locked")) return;
        document.documentElement.classList.add("calc-locked");
        document.body.classList.add("calc-locked");
        window.scrollTo({ top: 0, behavior: "instant" });
        window.dispatchEvent(new Event("resize"));
    }

    function goCalc(smooth) {
        unlock();
        returningHome = false;
        clearTimeout(lockTimer);
        if (!smooth || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            lockCalc();
            return;
        }
        pages.scrollIntoView({ behavior: "smooth", block: "start" });
        lockTimer = setTimeout(lockCalc, 750);
    }

    window.addEventListener("scroll", () => {
        if (returningHome) {
            if (window.scrollY <= 2) returningHome = false;
            return;
        }
        if (!document.documentElement.classList.contains("calc-locked") && pages.offsetTop > 0 && window.scrollY >= pages.offsetTop - 2) {
            lockCalc();
        }
    }, { passive: true });

    // « Accueil » du calculateur : seul moyen de revenir à la page de présentation
    document.addEventListener("click", e => {
        if (e.target.closest("#btn-home")) {
            e.stopImmediatePropagation();
            e.preventDefault();
            clearTimeout(lockTimer);
            returningHome = true;
            document.documentElement.classList.remove("calc-locked");
            document.body.classList.remove("calc-locked");
            window.scrollTo({ top: pages.offsetTop, behavior: "instant" });
            requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "smooth" }));
            setTimeout(() => { returningHome = false; }, 900);
        }
    }, true);

    $("#btn-open-calc").addEventListener("click", () => goCalc(true));

    // ─── Tutoriel : fenêtres successives, une par partie de l'application ───
    const STEPS = [
        { title: "Bienvenue dans le calculateur",
          text: "Cette visite présente chaque partie de l’application en quelques étapes. Utilisez « Suivant » ou les flèches du clavier pour avancer." },
        { target: ".map-wrapper", title: "La carte",
          text: "C’est ici qu’apparaîtront vos itinéraires. Déplacez-la, zoomez, ou cliquez dessus pour choisir un point. La légende en haut à droite s’adapte automatiquement aux tracés affichés." },
        { target: ".itineraires-bar", title: "Les itinéraires",
          text: "Une fois vos points choisis, un bouton s’active pour chaque type d’itinéraire : le plus rapide, à proximité de la végétation, de l’eau, avec le moins de bruit, ou végé & eau. Cliquez sur un bouton ou sur un tracé pour le mettre en évidence." },
        { target: ".panel-top-actions", title: "Accueil et export",
          text: "« Accueil » vous ramène à la page de présentation. « Exporter GPX » devient disponible lorsqu’un itinéraire est sélectionné : vous pouvez l’emporter dans votre application de randonnée." },
        { target: ".seg", mode: "ab", title: "Le type d’itinéraire",
          text: "Choisissez « Départ → Arrivé » pour aller d’un point à un autre, ou « Boucle » pour revenir à votre point de départ." },
        { target: "#encart", mode: "ab", title: "Départ → Arrivé : vos deux points",
          text: "Indiquez un point de départ et une destination. Deux solutions : écrire une adresse dans le champ de recherche, ou cliquer sur le pin puis choisir un endroit sur la carte (vous pouvez aussi déplacer les pins ensuite)." },
        { target: () => $("#detour-toggle").closest(".encart-block"), mode: "ab", title: "Le détour imposé",
          text: "Par défaut (« Auto »), le détour autorisé dépend de la distance. Activez l’interrupteur pour imposer vous-même, de 1 à 15 km, la distance en plus par rapport au chemin le plus court : l’itinéraire fera cette distance de plus (à 2 % près) et passera par le plus de nature possible." },
        { target: "#encart", mode: "loop", title: "Le mode boucle",
          text: "Choisissez la distance de la boucle (de 2 à 15 km) avec le curseur, puis le point de départ, de la même façon qu’en mode Départ → Arrivé." },
        { target: ".panel", mode: "ab", title: "Les résultats",
          text: "Quand un itinéraire est sélectionné, ce panneau affiche le type d’environnement le long du trajet (la barre colorée) et la composition des tronçons : végétation, eau, urbain." },
        { target: ".health", mode: "ab", title: "Information santé",
          text: "Un tableau estime la dépense énergétique à pied (marche, course) ou à vélo selon la distance. Vous pouvez aussi renseigner votre sexe et votre poids, de façon facultative." },
        { title: "À vous de jouer !",
          text: "Choisissez vos points, puis cliquez sur un itinéraire. Vous pouvez relancer cette visite à tout moment depuis la page de présentation, avec le bouton « Tutoriel »." }
    ];

    let root, shield, spot, card, idx = 0, initialMode = null, lastFocus = null;

    const modeBtn = m => $('.seg-btn[data-mode="' + m + '"]', calc);
    const activeMode = () => { const b = $(".seg-btn.active", calc); return b ? b.dataset.mode : null; };
    function setMode(m) {
        const b = m && modeBtn(m);
        if (b && !b.classList.contains("active")) b.click();
    }
    const targetOf = step => typeof step.target === "function" ? step.target() : step.target && $(step.target, calc);

    function build() {
        root = document.createElement("div");
        root.innerHTML =
            '<div class="tour-shield"></div><div class="tour-spot" hidden></div>' +
            '<div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title">' +
            '<span class="tour-count"></span><h3 id="tour-title"></h3><p></p><div class="tour-dots"></div>' +
            '<div class="tour-nav"><button type="button" class="tour-skip">Passer</button>' +
            '<button type="button" class="btn-prev">Précédent</button>' +
            '<button type="button" class="btn-blue tour-next">Suivant</button></div></div>';
        document.body.appendChild(root);
        shield = $(".tour-shield", root); spot = $(".tour-spot", root); card = $(".tour-card", root);
        $(".tour-skip", root).addEventListener("click", close);
        $(".btn-prev", root).addEventListener("click", () => show(idx - 1));
        $(".tour-next", root).addEventListener("click", () => (idx === STEPS.length - 1 ? close() : show(idx + 1)));
        $(".tour-dots", root).innerHTML = STEPS.map(() => "<i></i>").join("");
    }

    function placeCard(r) {
        const cw = card.offsetWidth, ch = card.offsetHeight, vw = innerWidth, vh = innerHeight, g = 20;
        const clamp = (v, a, b) => Math.max(a, Math.min(v, b));
        let x = (vw - cw) / 2, y = (vh - ch) / 2;
        if (r) {
            const midY = clamp(r.top + r.height / 2 - ch / 2, 12, vh - ch - 12);
            if (r.right + g + cw <= vw - 12)       { x = r.right + g;     y = midY; }
            else if (r.left - g - cw >= 12)        { x = r.left - g - cw; y = midY; }
            else if (r.bottom + g + ch <= vh - 12) { x = clamp(r.left, 12, vw - cw - 12); y = r.bottom + g; }
            else if (r.top - g - ch >= 12)         { x = clamp(r.left, 12, vw - cw - 12); y = r.top - g - ch; }
            else                                   { x = (vw - cw) / 2; y = vh - ch - 20; }   // cible très grande : fenêtre en bas
        }
        card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    }

    function measure(step) {
        const el = targetOf(step);
        if (!el || !el.offsetWidth) { spot.hidden = true; shield.classList.add("no-target"); placeCard(null); return; }
        const r = el.getBoundingClientRect(), pad = 8;
        shield.classList.remove("no-target");
        spot.hidden = false;
        Object.assign(spot.style, { left: r.left - pad + "px", top: r.top - pad + "px", width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px" });
        placeCard({ left: r.left - pad, top: r.top - pad, right: r.right + pad, bottom: r.bottom + pad, width: r.width + pad * 2, height: r.height + pad * 2 });
    }

    function show(i) {
        idx = Math.max(0, Math.min(i, STEPS.length - 1));
        const step = STEPS[idx];
        setMode(step.mode);
        $(".tour-count", root).textContent = "Étape " + (idx + 1) + " / " + STEPS.length;
        $("h3", card).textContent = step.title;
        $("p", card).textContent = step.text;
        [...$(".tour-dots", root).children].forEach((d, k) => d.classList.toggle("on", k <= idx));
        $(".btn-prev", root).hidden = idx === 0;
        $(".tour-next", root).textContent = idx === STEPS.length - 1 ? "Terminer" : idx === 0 ? "Commencer" : "Suivant";
        setTimeout(() => {                      // laisse l'interface changer de mode avant de mesurer
            const el = targetOf(step);
            if (el) el.scrollIntoView({ behavior: "instant", block: "nearest" });
            measure(step);
            $(".tour-next", root).focus({ preventScroll: true });
        }, 80);
    }

    function onKey(e) {
        if (e.key === "Escape") close();
        else if (e.key === "ArrowRight") { e.preventDefault(); idx === STEPS.length - 1 ? close() : show(idx + 1); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); show(idx - 1); }
    }
    const onResize = () => measure(STEPS[idx]);

    function open() {
        if (root) return;
        lastFocus = document.activeElement;
        goCalc(false);
        initialMode = activeMode();
        document.documentElement.style.overflow = "hidden";
        build();
        document.addEventListener("keydown", onKey);
        window.addEventListener("resize", onResize);
        setTimeout(() => show(0), 100);
    }

    function close() {
        if (!root) return;
        document.removeEventListener("keydown", onKey);
        window.removeEventListener("resize", onResize);
        setMode(initialMode);                       // remet le mode d'origine
        root.remove(); root = null;
        document.documentElement.style.overflow = "";
        if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
    }

    $("#btn-tuto").addEventListener("click", open);
    $("#btn-tuto-calc")?.addEventListener("click", open);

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
            if (x + w > window.innerWidth - 8)  x = e.clientX - OFFSET - w;
            if (y + h > window.innerHeight - 8) y = e.clientY - OFFSET - h;
            pop.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
        }
        items.forEach(li => {
            new Image().src = li.dataset.gif;
            li.addEventListener("mouseenter", e => { img.src = li.dataset.gif; pop.classList.add("show"); place(e); });
            li.addEventListener("mousemove", place);
            li.addEventListener("mouseleave", () => pop.classList.remove("show"));
        });
        window.addEventListener("scroll", () => pop.classList.remove("show"), { passive: true });
    })();
})();
