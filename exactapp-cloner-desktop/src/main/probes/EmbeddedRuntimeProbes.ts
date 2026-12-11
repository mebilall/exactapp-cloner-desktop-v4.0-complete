/**
 * Self-Contained Embedded In-Page Runtime Probes (ExactApp Cloner Desktop v4.0).
 *
 * Replaces the missing `../exactapp-cloner-v1/` files with deterministic,
 * zero-dependency runtime probes injected into BOTH the main Studio window
 * AND every same-origin / cross-origin child `<iframe>` (e.g. Webflow's `#site-iframe-next` canvas).
 */

export const UI_DESIGN_CANVAS_AND_CSSOM_PROBE_SOURCE = `(function () {
  if (globalThis.__ExactApp && globalThis.__ExactApp.__v4UiAnalyzerInstalled) return;
  globalThis.__ExactApp = globalThis.__ExactApp || {};
  globalThis.__ExactApp.__v4UiAnalyzerInstalled = true;

  function collectAllLiveCssText(doc) {
    var chunks = [];
    var customProps = {};
    var keyframes = {};
    var fontFaces = [];
    var totalRules = 0;

    function inspectRules(ruleList) {
      if (!ruleList) return;
      for (var i = 0; i < ruleList.length; i++) {
        var rule = ruleList[i];
        totalRules++;
        try {
          if (rule.cssText) {
            chunks.push(rule.cssText);
          }
          if (rule.type === 1 && rule.style) {
            for (var s = 0; s < rule.style.length; s++) {
              var prop = rule.style[s];
              if (prop && prop.indexOf("--") === 0 && !(prop in customProps)) {
                customProps[prop] = rule.style.getPropertyValue(prop).trim();
              }
            }
          }
          if (rule.type === 7 && rule.name) {
            keyframes[rule.name] = rule.cssText;
          }
          if (rule.type === 5 && fontFaces.length < 30) {
            fontFaces.push(rule.cssText);
          }
          if (rule.cssRules && rule.cssRules.length) {
            for (var n = 0; n < rule.cssRules.length; n++) {
              var sub = rule.cssRules[n];
              if (sub.type === 1 && sub.style) {
                for (var sp = 0; sp < sub.style.length; sp++) {
                  var pName = sub.style[sp];
                  if (pName && pName.indexOf("--") === 0 && !(pName in customProps)) {
                    customProps[pName] = sub.style.getPropertyValue(pName).trim();
                  }
                }
              }
            }
          }
        } catch (_) {}
      }
    }

    try {
      var sheets = Array.prototype.slice.call(doc.styleSheets || []);
      if (doc.adoptedStyleSheets && doc.adoptedStyleSheets.length) {
        sheets = sheets.concat(Array.prototype.slice.call(doc.adoptedStyleSheets));
      }
      for (var idx = 0; idx < sheets.length; idx++) {
        try {
          inspectRules(sheets[idx].cssRules);
        } catch (_) {}
      }
    } catch (_) {}

    try {
      var rootStyle = getComputedStyle(doc.documentElement);
      for (var r = 0; r < rootStyle.length; r++) {
        var rp = rootStyle[r];
        if (rp && rp.indexOf("--") === 0 && !(rp in customProps)) {
          customProps[rp] = rootStyle.getPropertyValue(rp).trim();
        }
      }
    } catch (_) {}

    return {
      combinedCss: chunks.join("\\n"),
      customProps: customProps,
      keyframes: keyframes,
      fontFaces: fontFaces,
      totalRules: totalRules
    };
  }

  function extractGlobalDesignTokens() {
    var cssData = collectAllLiveCssText(document);
    var bgColors = {};
    var textColors = {};
    var fontFamilies = {};
    var borderRadii = {};

    var sampleNodes = document.querySelectorAll("body, header, nav, aside, main, section, button, input, select, [role='toolbar'], [role='dialog'], [class*='panel'], [class*='canvas'], [class*='inspector'], [class*='toolbar']");
    var limit = Math.min(sampleNodes.length, 180);
    for (var i = 0; i < limit; i++) {
      try {
        var cs = getComputedStyle(sampleNodes[i]);
        if (cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") {
          bgColors[cs.backgroundColor] = (bgColors[cs.backgroundColor] || 0) + 1;
        }
        if (cs.color) {
          textColors[cs.color] = (textColors[cs.color] || 0) + 1;
        }
        if (cs.fontFamily) {
          fontFamilies[cs.fontFamily] = (fontFamilies[cs.fontFamily] || 0) + 1;
        }
        if (cs.borderRadius && cs.borderRadius !== "0px") {
          borderRadii[cs.borderRadius] = (borderRadii[cs.borderRadius] || 0) + 1;
        }
      } catch (_) {}
    }

    function topKeys(mapObj, max) {
      return Object.keys(mapObj)
        .sort(function (a, b) { return mapObj[b] - mapObj[a]; })
        .slice(0, max);
    }

    return {
      cssCustomProperties: cssData.customProps,
      keyframes: cssData.keyframes,
      fontFaces: cssData.fontFaces,
      totalCssRulesCaptured: cssData.totalRules,
      computedPalette: {
        surfaces: topKeys(bgColors, 14),
        foregrounds: topKeys(textColors, 10),
        fontFamilies: topKeys(fontFamilies, 6),
        radii: topKeys(borderRadii, 8)
      }
    };
  }

  function buildShortSelector(el) {
    if (!el || !el.tagName) return "unknown";
    var tag = el.tagName.toLowerCase();
    if (el.id) return tag + "#" + el.id;
    var testId = el.getAttribute("data-testid") || el.getAttribute("data-automation-id") || el.getAttribute("data-wf-id");
    if (testId) return tag + '[data-id="' + testId + '"]';
    var cls = typeof el.className === "string" ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join(".") : "";
    return cls ? tag + "." + cls : tag;
  }

  function extractAppShellTopology() {
    var vw = Math.max(window.innerWidth || 1280, 1);
    var vh = Math.max(window.innerHeight || 800, 1);
    var panels = [];
    var seenEls = new Set();

    var candidates = document.querySelectorAll(
      "header, nav, aside, main, footer, [role='toolbar'], [role='navigation'], [role='complementary'], [role='main'], [class*='toolbar'], [class*='sidebar'], [class*='rail'], [class*='panel'], [class*='inspector'], [class*='navigator'], [class*='canvas'], [class*='viewport'], [class*='artboard'], [class*='designer'], iframe, canvas"
    );

    for (var i = 0; i < candidates.length && panels.length < 28; i++) {
      var el = candidates[i];
      if (seenEls.has(el)) continue;
      var rect = el.getBoundingClientRect();
      if (rect.width < 32 || rect.height < 24) continue;
      var cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity || 1) < 0.05) continue;

      var region = null;
      var tag = el.tagName.toLowerCase();
      var hint = (
        (el.id || "") + " " +
        (typeof el.className === "string" ? el.className : "") + " " +
        (el.getAttribute("aria-label") || "") + " " +
        (el.getAttribute("role") || "")
      ).toLowerCase();

      if (tag === "iframe" || tag === "canvas" || /canvas|artboard|stage|viewport|site-iframe|workspace-center/.test(hint)) {
        if (rect.width >= vw * 0.25 && rect.height >= vh * 0.25) {
          region = "center_canvas";
        }
      }
      if (!region && rect.top <= 64 && rect.height <= 96 && rect.width >= vw * 0.45) {
        region = "top_toolbar";
      }
      if (!region && rect.bottom >= vh - 56 && rect.height <= 64 && rect.width >= vw * 0.35) {
        region = "bottom_bar";
      }
      if (!region && rect.left <= 12 && rect.width <= 84 && rect.height >= vh * 0.35) {
        region = "left_rail";
      }
      if (!region && rect.left <= 90 && rect.width > 84 && rect.width <= vw * 0.36 && rect.height >= vh * 0.35) {
        region = "left_drawer";
      }
      if (!region && rect.right >= vw - 24 && rect.width >= 180 && rect.width <= vw * 0.42 && rect.height >= vh * 0.35) {
        region = "right_inspector";
      }
      if (!region && (cs.position === "fixed" || cs.position === "absolute") && (parseInt(cs.zIndex, 10) || 0) >= 20 && rect.width >= 140) {
        region = "floating_portal";
      }

      if (!region) continue;
      seenEls.add(el);

      var controls = [];
      var innerBtns = el.querySelectorAll("button, [role='button'], [role='tab'], input, select, [aria-label]");
      for (var b = 0; b < innerBtns.length && controls.length < 24; b++) {
        var lbl = (
          innerBtns[b].getAttribute("aria-label") ||
          innerBtns[b].getAttribute("title") ||
          innerBtns[b].getAttribute("placeholder") ||
          innerBtns[b].textContent ||
          ""
        ).trim().replace(/\\s+/g, " ").slice(0, 48);
        if (lbl && controls.indexOf(lbl) === -1) {
          controls.push(lbl);
        }
      }

      panels.push({
        region: region,
        selector: buildShortSelector(el),
        tagName: tag,
        label: (el.getAttribute("aria-label") || el.id || region).slice(0, 64),
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        },
        layoutMode: cs.display + (cs.display.indexOf("flex") !== -1 ? " (" + cs.flexDirection + ")" : ""),
        backgroundColor: cs.backgroundColor,
        borderCss: cs.border || cs.borderBottom || cs.borderRight || "",
        controlLabels: controls
      });
    }

    var hasIframeArtboard = panels.some(function (p) { return p.region === "center_canvas" && p.tagName === "iframe"; }) ||
      document.querySelectorAll("iframe").length > 0;
    var hasHtml5Canvas = document.querySelectorAll("canvas").length > 0;
    var hasSvgCanvas = document.querySelectorAll("svg.react-flow__edges, svg[class*='canvas'], main svg").length > 0;

    var score = 0;
    if (panels.some(function (p) { return p.region === "top_toolbar"; })) score += 20;
    if (panels.some(function (p) { return p.region === "left_rail" || p.region === "left_drawer"; })) score += 25;
    if (panels.some(function (p) { return p.region === "center_canvas"; })) score += 30;
    if (panels.some(function (p) { return p.region === "right_inspector"; })) score += 25;

    return {
      panels: panels,
      hasIframeArtboard: hasIframeArtboard,
      hasHtml5Canvas: hasHtml5Canvas,
      hasSvgCanvas: hasSvgCanvas,
      editorConfidenceScore: score
    };
  }

  function serializeDocumentCleanly(doc, options) {
    options = options || {};
    var cssData = collectAllLiveCssText(doc);
    var cloneRoot = doc.documentElement.cloneNode(true);

    var scripts = cloneRoot.querySelectorAll("script");
    for (var s = 0; s < scripts.length; s++) {
      if (scripts[s].parentNode) scripts[s].parentNode.removeChild(scripts[s]);
    }

    var origInputs = doc.querySelectorAll("input, textarea, select");
    var cloneInputs = cloneRoot.querySelectorAll("input, textarea, select");
    for (var ii = 0; ii < origInputs.length && ii < cloneInputs.length; ii++) {
      try {
        if (origInputs[ii].tagName === "INPUT") {
          cloneInputs[ii].setAttribute("value", origInputs[ii].value || "");
          if (origInputs[ii].checked) cloneInputs[ii].setAttribute("checked", "checked");
        } else if (origInputs[ii].tagName === "TEXTAREA") {
          cloneInputs[ii].textContent = origInputs[ii].value || "";
        }
      } catch (_) {}
    }

    var origCanvases = doc.querySelectorAll("canvas");
    var cloneCanvases = cloneRoot.querySelectorAll("canvas");
    var canvasSurfaces = [];
    for (var c = 0; c < origCanvases.length; c++) {
      var origC = origCanvases[c];
      var cRect = origC.getBoundingClientRect();
      var dataUrl = undefined;
      try {
        if (origC.width > 0 && origC.height > 0 && origC.width <= 4096 && origC.height <= 4096) {
          dataUrl = origC.toDataURL("image/png");
        }
      } catch (_) {}

      var ctxType = "unknown";
      try {
        if (origC.__exactAppCtxType) ctxType = origC.__exactAppCtxType;
      } catch (_) {}

      canvasSurfaces.push({
        canvasId: origC.id || "canvas-" + (c + 1),
        selector: buildShortSelector(origC),
        contextType: ctxType,
        width: origC.width,
        height: origC.height,
        cssRect: {
          x: Math.round(cRect.x),
          y: Math.round(cRect.y),
          width: Math.round(cRect.width),
          height: Math.round(cRect.height)
        },
        dataUrlPng: dataUrl && dataUrl.length < 1800000 ? dataUrl : undefined
      });

      if (dataUrl && cloneCanvases[c] && cloneCanvases[c].parentNode) {
        var img = doc.createElement("img");
        img.setAttribute("src", dataUrl);
        img.setAttribute("alt", "Captured Canvas Viewport");
        img.setAttribute(
          "style",
          "width:" + Math.max(1, Math.round(cRect.width)) + "px;height:" + Math.max(1, Math.round(cRect.height)) + "px;display:block;object-fit:contain;"
        );
        cloneCanvases[c].parentNode.replaceChild(img, cloneCanvases[c]);
      }
    }

    var iframeArtboards = [];
    if (!options.skipNestedIframes) {
      var origIframes = doc.querySelectorAll("iframe");
      var cloneIframes = cloneRoot.querySelectorAll("iframe");
      for (var f = 0; f < origIframes.length; f++) {
        var ifr = origIframes[f];
        var fRect = ifr.getBoundingClientRect();
        var isArtboard = fRect.width >= 240 && fRect.height >= 180;
        try {
          var childDoc = ifr.contentDocument;
          if (childDoc && childDoc.documentElement) {
            var childSerialized = serializeDocumentCleanly(childDoc, { skipNestedIframes: true });
            iframeArtboards.push({
              frameId: ifr.id || ifr.name || "iframe-" + (f + 1),
              url: childDoc.location ? childDoc.location.href : (ifr.src || "about:srcdoc"),
              title: childDoc.title || ifr.title || "Embedded Canvas Artboard",
              nameOrId: ifr.id || ifr.name || "canvas-iframe-" + (f + 1),
              rect: {
                x: Math.round(fRect.x),
                y: Math.round(fRect.y),
                width: Math.round(fRect.width),
                height: Math.round(fRect.height)
              },
              isCanvasArtboard: isArtboard,
              domExactHtml: childSerialized.domExactHtml,
              combinedCssText: childSerialized.combinedCssText,
              standaloneSrcdocHtml: childSerialized.standaloneHtml,
              nodeCount: childDoc.querySelectorAll("*").length
            });
            if (cloneIframes[f]) {
              cloneIframes[f].removeAttribute("src");
              cloneIframes[f].setAttribute("srcdoc", childSerialized.standaloneHtml);
            }
          }
        } catch (_) {
          iframeArtboards.push({
            frameId: ifr.id || ifr.name || "cross-origin-iframe-" + (f + 1),
            url: ifr.src || "",
            title: ifr.title || "Cross-Origin Canvas Iframe",
            nameOrId: ifr.id || ifr.name || "cross-origin-iframe-" + (f + 1),
            rect: {
              x: Math.round(fRect.x),
              y: Math.round(fRect.y),
              width: Math.round(fRect.width),
              height: Math.round(fRect.height)
            },
            isCanvasArtboard: isArtboard,
            domExactHtml: "",
            combinedCssText: "",
            standaloneSrcdocHtml: "",
            nodeCount: 0
          });
        }
      }
    }

    var allOrig = doc.querySelectorAll("*");
    var allClone = cloneRoot.querySelectorAll("*");
    var count = Math.min(allOrig.length, allClone.length, 4000);
    for (var k = 0; k < count; k++) {
      try {
        if (allOrig[k].shadowRoot && allClone[k]) {
          var shadowHolder = doc.createElement("div");
          shadowHolder.setAttribute("data-shadow-host", allOrig[k].tagName.toLowerCase());
          shadowHolder.innerHTML = allOrig[k].shadowRoot.innerHTML;
          allClone[k].appendChild(shadowHolder);
        }
      } catch (_) {}
    }

    var headEl = cloneRoot.querySelector("head");
    if (!headEl) {
      headEl = doc.createElement("head");
      cloneRoot.insertBefore(headEl, cloneRoot.firstChild);
    }
    var styleTag = doc.createElement("style");
    styleTag.setAttribute("data-exactapp-cssom", "v4");
    styleTag.textContent = cssData.combinedCss;
    headEl.appendChild(styleTag);

    var standaloneHtml = "<!DOCTYPE html>\\n" + cloneRoot.outerHTML;
    return {
      domExactHtml: doc.body ? doc.body.outerHTML : doc.documentElement.outerHTML,
      combinedCssText: cssData.combinedCss,
      standaloneHtml: standaloneHtml,
      iframeArtboards: iframeArtboards,
      canvasSurfaces: canvasSurfaces
    };
  }

  try {
    var origGetCtx = HTMLCanvasElement.prototype.getContext;
    if (origGetCtx && !HTMLCanvasElement.prototype.__exactAppHooked) {
      HTMLCanvasElement.prototype.__exactAppHooked = true;
      HTMLCanvasElement.prototype.getContext = function (type, attrs) {
        this.__exactAppCtxType = String(type || "unknown");
        if ((type === "webgl" || type === "webgl2") && (!attrs || attrs.preserveDrawingBuffer === undefined)) {
          attrs = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true });
        }
        return origGetCtx.call(this, type, attrs);
      };
    }
  } catch (_) {}

  globalThis.__ExactApp.UiDesignAnalyzer = {
    extractGlobalDesignTokens: extractGlobalDesignTokens,
    extractAppShellTopology: extractAppShellTopology,
    captureViewSnapshot: function () {
      return serializeDocumentCleanly(document, {});
    }
  };
})();`;

export const DEEP_PAGE_BRIDGE_AND_EDITOR_PROBE_SOURCE = `(function () {
  if (globalThis.__ExactAppPageBridgeV4Installed) return;
  globalThis.__ExactAppPageBridgeV4Installed = true;

  var recordedEffects = [];
  var recordedIpcMessages = [];
  var recordedCanvasMutations = [];
  var recordedKeyboardShortcuts = [];
  var dragDropSchemas = [];
  var clipboardSchemas = [];
  var previousStoresSnapshot = {};

  function safeClone(val, depth) {
    if (depth === undefined) depth = 0;
    if (depth > 4) return "[MaxDepth]";
    if (val === null || val === undefined) return val;
    var t = typeof val;
    if (t === "string") return val.length > 500 ? val.slice(0, 500) + "..." : val;
    if (t === "number" || t === "boolean") return val;
    if (t === "function") return "[Function " + (val.name || "anonymous") + "]";
    if (val instanceof Node) return "[DOMNode " + val.nodeName + "]";
    if (Array.isArray(val)) {
      return val.slice(0, 15).map(function (item) { return safeClone(item, depth + 1); });
    }
    if (t === "object") {
      if (val instanceof Map) {
        var mObj = {};
        var mCount = 0;
        val.forEach(function (v, k) {
          if (mCount++ < 15) mObj[String(k)] = safeClone(v, depth + 1);
        });
        return mObj;
      }
      if (val instanceof Set) {
        return Array.from(val).slice(0, 15).map(function (v) { return safeClone(v, depth + 1); });
      }
      var out = {};
      var keys = Object.keys(val);
      for (var i = 0; i < Math.min(keys.length, 28); i++) {
        var k = keys[i];
        if (k.indexOf("__react") === 0 || k === "_owner" || k === "_store" || k === "stateNode" || k === "return" || k === "alternate") continue;
        try {
          out[k] = safeClone(val[k], depth + 1);
        } catch (_) {}
      }
      return out;
    }
    return String(val);
  }

  function shortLabel(el) {
    if (!el || !el.tagName) return "";
    return (
      el.getAttribute("aria-label") ||
      el.getAttribute("title") ||
      el.getAttribute("data-testid") ||
      el.getAttribute("data-automation-id") ||
      (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 60)
    );
  }

  function shortSelector(el) {
    if (!el || !el.tagName) return "unknown";
    var tag = el.tagName.toLowerCase();
    if (el.id) return tag + "#" + el.id;
    var cls = typeof el.className === "string" ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join(".") : "";
    return cls ? tag + "." + cls : tag;
  }

  document.addEventListener("click", function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest("button, a, [role='button'], [role='tab'], [role='menuitem'], [data-testid], div, span") : ev.target;
    if (!el) return;
    if (recordedEffects.length < 150) {
      recordedEffects.push({
        kind: "click",
        frame: "main",
        selector: shortSelector(el),
        targetLabel: shortLabel(el),
        x: Math.round(ev.clientX),
        y: Math.round(ev.clientY),
        ts: Date.now()
      });
    }
  }, true);

  document.addEventListener("input", function (ev) {
    var el = ev.target;
    if (!el) return;
    if (recordedEffects.length < 150) {
      recordedEffects.push({
        kind: el.isContentEditable ? "inline_canvas_text_edit" : "inspector_input_change",
        frame: "main",
        selector: shortSelector(el),
        targetLabel: el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("name") || el.getAttribute("placeholder")) || shortSelector(el),
        valuePreview: el.isContentEditable ? (el.textContent || "").slice(0, 80) : String(el.value || "").slice(0, 80),
        ts: Date.now()
      });
    }
  }, true);

  document.addEventListener("keydown", function (ev) {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || /^F\\d+$/.test(ev.key) || ev.key === "Delete" || ev.key === "Backspace" || ev.key === "Escape") {
      var combo = [
        ev.ctrlKey ? "Ctrl" : "",
        ev.metaKey ? "Meta" : "",
        ev.shiftKey ? "Shift" : "",
        ev.altKey ? "Alt" : "",
        ev.key
      ].filter(Boolean).join("+");
      if (recordedKeyboardShortcuts.indexOf(combo) === -1 && recordedKeyboardShortcuts.length < 50) {
        recordedKeyboardShortcuts.push(combo);
      }
      if (recordedEffects.length < 150) {
        recordedEffects.push({
          kind: "keyboard_shortcut",
          combo: combo,
          targetSelector: shortSelector(ev.target),
          ts: Date.now()
        });
      }
    }
  }, true);

  document.addEventListener("dragstart", function (ev) {
    var types = ev.dataTransfer ? Array.from(ev.dataTransfer.types || []) : [];
    if (dragDropSchemas.length < 30) {
      dragDropSchemas.push({ event: "dragstart", sourceSelector: shortSelector(ev.target), mimeTypes: types });
    }
    if (recordedEffects.length < 150) {
      recordedEffects.push({
        kind: "dragstart",
        selector: shortSelector(ev.target),
        targetLabel: shortLabel(ev.target),
        mimeTypes: types,
        ts: Date.now()
      });
    }
  }, true);

  document.addEventListener("drop", function (ev) {
    var types = ev.dataTransfer ? Array.from(ev.dataTransfer.types || []) : [];
    if (recordedEffects.length < 150) {
      recordedEffects.push({
        kind: "drop",
        selector: shortSelector(ev.target),
        x: Math.round(ev.clientX),
        y: Math.round(ev.clientY),
        mimeTypes: types,
        ts: Date.now()
      });
    }
  }, true);

  document.addEventListener("copy", function (ev) {
    var types = ev.clipboardData ? Array.from(ev.clipboardData.types || []) : [];
    if (clipboardSchemas.length < 20) {
      clipboardSchemas.push({ event: "copy", mimeTypes: types });
    }
  }, true);

  try {
    window.addEventListener("message", function (ev) {
      if (ev.data && typeof ev.data === "object" && ev.data.__exactapp_internal) {
        if (ev.data.kind === "iframe_canvas_mutation" && ev.data.record && recordedCanvasMutations.length < 160) {
          recordedCanvasMutations.push(ev.data.record);
        }
        return;
      }
      if (recordedIpcMessages.length < 100) {
        recordedIpcMessages.push({
          channel: "window.postMessage",
          origin: ev.origin || "",
          payloadPreview: safeClone(ev.data, 2),
          ts: Date.now()
        });
      }
    });

    var origWorkerPost = Worker.prototype.postMessage;
    if (origWorkerPost && !Worker.prototype.__exactAppHooked) {
      Worker.prototype.__exactAppHooked = true;
      Worker.prototype.postMessage = function (msg, transfer) {
        if (recordedIpcMessages.length < 100) {
          recordedIpcMessages.push({
            channel: "Worker.postMessage",
            direction: "main_to_worker",
            payloadPreview: safeClone(msg, 2),
            ts: Date.now()
          });
        }
        return origWorkerPost.call(this, msg, transfer);
      };
    }
  } catch (_) {}

  var observedDocElements = typeof WeakSet !== "undefined" ? new WeakSet() : null;
  var hookedIframeLoads = typeof WeakSet !== "undefined" ? new WeakSet() : null;
  var hookedClickDocs = typeof WeakSet !== "undefined" ? new WeakSet() : null;
  var isChildFrame = false;
  var isCrossOriginChildFrame = false;
  try {
    isChildFrame = window.self !== window.top;
    if (isChildFrame) {
      try {
        void window.top.location.href;
      } catch (_) {
        isCrossOriginChildFrame = true;
      }
    }
  } catch (_) {
    isChildFrame = true;
    isCrossOriginChildFrame = true;
  }

  function pushCanvasMutation(rec) {
    if (recordedCanvasMutations.length < 160) {
      recordedCanvasMutations.push(rec);
    }
    if (isCrossOriginChildFrame) {
      try {
        window.top.postMessage({ __exactapp_internal: true, kind: "iframe_canvas_mutation", record: rec }, "*");
      } catch (_) {}
    }
  }

  function attachCanvasMutationObserver(doc, frameLabel) {
    if (!doc || !doc.documentElement) return;
    if (observedDocElements && observedDocElements.has(doc.documentElement)) return;
    try {
      var obs = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length && recordedCanvasMutations.length < 160; i++) {
          var m = mutations[i];
          if (m.type === "attributes" && m.target && m.target.nodeType === 1) {
            var attrName = m.attributeName || "attr";
            var newVal = m.target.getAttribute(attrName) || "";
            pushCanvasMutation({
              targetFrame: frameLabel,
              selector: shortSelector(m.target),
              mutationType: attrName === "style" || attrName === "class" ? "style_changed" : "attribute_changed",
              beforeSummary: m.oldValue ? String(m.oldValue).slice(0, 120) : undefined,
              afterSummary: attrName + "=" + newVal.slice(0, 140)
            });
          } else if (m.type === "childList") {
            if (m.addedNodes && m.addedNodes.length > 0) {
              var firstAdd = m.addedNodes[0];
              if (firstAdd.nodeType === 1) {
                pushCanvasMutation({
                  targetFrame: frameLabel,
                  selector: shortSelector(firstAdd),
                  mutationType: "added",
                  afterSummary: (firstAdd.outerHTML || "").slice(0, 180)
                });
              }
            }
            if (m.removedNodes && m.removedNodes.length > 0) {
              var firstRem = m.removedNodes[0];
              if (firstRem.nodeType === 1) {
                pushCanvasMutation({
                  targetFrame: frameLabel,
                  selector: shortSelector(firstRem),
                  mutationType: "removed",
                  beforeSummary: shortSelector(firstRem)
                });
              }
            }
          } else if (m.type === "characterData" && m.target && m.target.parentElement) {
            pushCanvasMutation({
              targetFrame: frameLabel,
              selector: shortSelector(m.target.parentElement),
              mutationType: "text_changed",
              beforeSummary: m.oldValue ? String(m.oldValue).slice(0, 80) : undefined,
              afterSummary: String(m.target.textContent || "").slice(0, 120)
            });
          }
        }
      });
      obs.observe(doc.documentElement, {
        attributes: true,
        attributeOldValue: true,
        childList: true,
        characterData: true,
        characterDataOldValue: true,
        subtree: true
      });
      if (observedDocElements) observedDocElements.add(doc.documentElement);
    } catch (_) {}
  }

  function bindAllIframeObservers() {
    attachCanvasMutationObserver(document, isChildFrame ? "iframe_canvas" : "main");
    if (isChildFrame) return;
    var iframes = document.querySelectorAll("iframe");
    for (var i = 0; i < iframes.length; i++) {
      try {
        if (hookedIframeLoads && !hookedIframeLoads.has(iframes[i])) {
          hookedIframeLoads.add(iframes[i]);
          iframes[i].addEventListener("load", bindAllIframeObservers);
        }
        if (iframes[i].contentDocument && iframes[i].contentDocument.documentElement) {
          attachCanvasMutationObserver(iframes[i].contentDocument, "iframe_canvas");
          if (hookedClickDocs && !hookedClickDocs.has(iframes[i].contentDocument.documentElement)) {
            hookedClickDocs.add(iframes[i].contentDocument.documentElement);
            iframes[i].contentDocument.addEventListener("click", function (ev) {
              if (recordedEffects.length < 150) {
                recordedEffects.push({
                  kind: "canvas_iframe_select_node",
                  frame: "iframe_canvas",
                  selector: shortSelector(ev.target),
                  targetLabel: shortLabel(ev.target),
                  ts: Date.now()
                });
              }
            }, true);
          }
        }
      } catch (_) {}
    }
  }
  bindAllIframeObservers();
  window.addEventListener("DOMContentLoaded", bindAllIframeObservers);
  window.addEventListener("load", bindAllIframeObservers);

  function inspectStateStoresAndFrameworkTree() {
    bindAllIframeObservers();
    var stores = {};
    var componentTree = [];
    var detectedFrameworks = [];

    var globalCandidates = [
      "__APP_STORE__",
      "__EDITOR_STORE__",
      "__INITIAL_STATE__",
      "__PRELOADED_STATE__",
      "__NEXT_DATA__",
      "__NUXT__",
      "webflow",
      "Webflow"
    ];
    for (var g = 0; g < globalCandidates.length; g++) {
      var gk = globalCandidates[g];
      try {
        if (window[gk] && typeof window[gk] === "object") {
          stores["window." + gk] = safeClone(
            typeof window[gk].getState === "function" ? window[gk].getState() : window[gk],
            0
          );
        }
      } catch (_) {}
    }

    try {
      var winKeys = Object.keys(window);
      for (var wk = 0; wk < winKeys.length; wk++) {
        var kName = winKeys[wk];
        if (/store|state|editor|canvas|designer|workflow|scene/i.test(kName)) {
          var val = window[kName];
          if (val && (typeof val === "object" || typeof val === "function")) {
            if (typeof val.getState === "function") {
              stores["store." + kName] = safeClone(val.getState(), 0);
            } else if (typeof val === "object" && !(val instanceof Node) && !(val instanceof Window)) {
              stores["global." + kName] = safeClone(val, 0);
            }
          }
        }
      }
    } catch (_) {}

    var rootFiber = null;
    var allEls = document.querySelectorAll("#root, #app, #__next, body > div, main, header");
    for (var eIdx = 0; eIdx < allEls.length && !rootFiber; eIdx++) {
      var el = allEls[eIdx];
      var propNames = Object.keys(el);
      for (var p = 0; p < propNames.length; p++) {
        if (propNames[p].indexOf("__reactContainer$") === 0 || propNames[p].indexOf("__reactFiber$") === 0) {
          rootFiber = el[propNames[p]];
          while (rootFiber && rootFiber.return) {
            rootFiber = rootFiber.return;
          }
          break;
        }
      }
    }

    if (rootFiber) {
      detectedFrameworks.push("React (Fiber Tree Introspected)");
      var fiberVisited = 0;
      var zustandIdx = 0;

      function walkFiber(fiber, depth) {
        if (!fiber || fiberVisited > 650 || depth > 28) return;
        fiberVisited++;

        var type = fiber.type;
        var compName = null;
        if (typeof type === "function") {
          compName = type.displayName || type.name || "AnonymousComponent";
        } else if (type && typeof type === "object") {
          compName = type.displayName || (type.render && (type.render.displayName || type.render.name)) || null;
        }

        if (compName && compName.length > 1 && componentTree.length < 90) {
          var hookStates = [];
          var hook = fiber.memoizedState;
          var hGuard = 0;
          while (hook && hGuard++ < 18) {
            try {
              if (hook.memoizedState && typeof hook.memoizedState === "object") {
                if ("value" in hook.memoizedState && typeof hook.memoizedState.getSnapshot === "function") {
                  var snapVal = hook.memoizedState.value;
                  if (snapVal && typeof snapVal === "object" && zustandIdx < 12) {
                    zustandIdx++;
                    stores["externalStore." + compName + "_" + zustandIdx] = safeClone(snapVal, 0);
                  }
                } else if (!(hook.memoizedState.deps && Array.isArray(hook.memoizedState.deps))) {
                  hookStates.push(safeClone(hook.memoizedState, 1));
                }
              } else if (typeof hook.memoizedState === "string" || typeof hook.memoizedState === "number" || typeof hook.memoizedState === "boolean") {
                hookStates.push(hook.memoizedState);
              }
            } catch (_) {}
            hook = hook.next;
          }

          if (hookStates.length > 0 && compName !== "AnonymousComponent") {
            stores["reactComponent." + compName] = hookStates.slice(0, 6);
          }

          componentTree.push({
            name: compName,
            depth: depth,
            propKeys: fiber.memoizedProps && typeof fiber.memoizedProps === "object"
              ? Object.keys(fiber.memoizedProps).filter(function (pk) { return pk !== "children"; }).slice(0, 12)
              : [],
            hooksCount: hGuard
          });
        }

        if (fiber.memoizedProps && fiber.memoizedProps.value && typeof fiber.memoizedProps.value === "object") {
          var ctxVal = fiber.memoizedProps.value;
          if (typeof ctxVal.getState === "function") {
            try {
              stores["contextStore.redux"] = safeClone(ctxVal.getState(), 0);
            } catch (_) {}
          }
        }

        if (fiber.child) walkFiber(fiber.child, depth + 1);
        if (fiber.sibling) walkFiber(fiber.sibling, depth);
      }

      walkFiber(rootFiber, 0);
    }

    var iframes = document.querySelectorAll("iframe");
    for (var fi = 0; fi < iframes.length; fi++) {
      try {
        var cDoc = iframes[fi].contentDocument;
        if (cDoc && cDoc.body) {
          stores["canvasIframe." + (iframes[fi].id || "frame_" + fi)] = {
            elementCount: cDoc.body.querySelectorAll("*").length,
            selectedSelectors: Array.from(cDoc.querySelectorAll("[data-selected], .w-selected, .is-selected, [aria-selected='true']"))
              .slice(0, 10)
              .map(shortSelector),
            rootChildrenTags: Array.from(cDoc.body.children).slice(0, 15).map(shortSelector)
          };
        }
      } catch (_) {}
    }

    return {
      detectedFrameworks: detectedFrameworks,
      stores: stores,
      componentTree: componentTree
    };
  }

  function diffObjects(before, after, prefix, outChanges) {
    if (outChanges.length >= 120) return;
    if (before === after) return;

    if (
      before === null || after === null ||
      typeof before !== "object" || typeof after !== "object" ||
      Array.isArray(before) !== Array.isArray(after)
    ) {
      outChanges.push({
        storeId: prefix.split(".")[0] || "app-state",
        path: prefix,
        changeType: before === undefined ? "added" : after === undefined ? "removed" : "modified",
        before: before,
        after: after
      });
      return;
    }

    if (Array.isArray(before) && Array.isArray(after)) {
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        outChanges.push({
          storeId: prefix.split(".")[0] || "app-state",
          path: prefix,
          changeType: "modified",
          before: before,
          after: after
        });
      }
      return;
    }

    var allKeys = new Set(Object.keys(before).concat(Object.keys(after)));
    allKeys.forEach(function (k) {
      var nextPath = prefix ? prefix + "." + k : k;
      if (!(k in before)) {
        outChanges.push({
          storeId: nextPath.split(".")[0] || "app-state",
          path: nextPath,
          changeType: "added",
          before: null,
          after: after[k]
        });
      } else if (!(k in after)) {
        outChanges.push({
          storeId: nextPath.split(".")[0] || "app-state",
          path: nextPath,
          changeType: "removed",
          before: before[k],
          after: null
        });
      } else {
        diffObjects(before[k], after[k], nextPath, outChanges);
      }
    });
  }

  function detectEditorArchetypes() {
    var iframes = document.querySelectorAll("iframe");
    var canvases = document.querySelectorAll("canvas");
    var styleInputs = document.querySelectorAll("input[type='number'], input[type='color'], input[type='range'], select, [role='slider'], [role='spinbutton'], [role='combobox']");
    var draggableItems = document.querySelectorAll("[draggable='true']");

    return {
      isVisualDomBuilderWithIframe: iframes.length > 0 && styleInputs.length >= 2,
      isCanvas2dOrWebglEditor: canvases.length > 0,
      isNodeGraphBuilder: Boolean(document.querySelector(".react-flow__node, .rete-connection-path, [data-node-id]")),
      iframeCount: iframes.length,
      canvasCount: canvases.length,
      inspectorControlCount: styleInputs.length,
      draggablePaletteItemCount: draggableItems.length
    };
  }

  window.addEventListener("__exactapp_bridge_req__", function (ev) {
    var req = {};
    try {
      req = typeof ev.detail === "string" ? JSON.parse(ev.detail) : (ev.detail || {});
    } catch (_) {}

    var current = inspectStateStoresAndFrameworkTree();
    var changes = [];
    diffObjects(previousStoresSnapshot, current.stores, "", changes);
    previousStoresSnapshot = JSON.parse(JSON.stringify(current.stores || {}));

    var effectsBatch = recordedEffects.splice(0, recordedEffects.length);
    var ipcBatch = recordedIpcMessages.splice(0, recordedIpcMessages.length);
    var mutBatch = recordedCanvasMutations.splice(0, recordedCanvasMutations.length);

    var responsePayload = {
      ok: true,
      requestId: req.requestId,
      url: location.href,
      metaFramework: window.__NEXT_DATA__ ? "Next.js" : window.__NUXT__ ? "Nuxt" : null,
      frameworkAndStores: current,
      stateDiffs: { changes: changes },
      canvasDomMutations: mutBatch,
      effects: effectsBatch,
      archetypes: detectEditorArchetypes(),
      motionEngines: {
        activeAnimationsCount: document.getAnimations ? document.getAnimations().length : 0
      },
      appLogic: {
        ipcMessages: ipcBatch,
        keyboardShortcuts: recordedKeyboardShortcuts.slice(),
        dragDropSchemas: dragDropSchemas.slice(),
        clipboardSchemas: clipboardSchemas.slice()
      }
    };

    window.dispatchEvent(new CustomEvent("__exactapp_bridge_res__", {
      detail: JSON.stringify(responsePayload)
    }));
  });
})();`;
