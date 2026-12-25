import { React as R } from "@webpack/common";
import { createCanvas as h } from "./index.js";

var k=["getScene","setScene","getCheckpoint","restoreCheckpoint","exportPng","exportSvg","setHandDrawn","undo","redo","canUndo","canRedo","setTool","getTool","setStyle","getStyle","getSelectionStyle","insertImage","commitText","getSelection","setSelection","deleteSelection","duplicateSelection","copySelection","cutSelection","pasteSelection","rotateSelection","groupSelection","ungroupSelection","reorderSelection","setLocked","zoomToFit","zoomTo","getViewport","isEmpty","isDirty","markSaved","setTheme","setReadOnly","setTools","focus","getStats","resetStats","destroy","getSelectionLayoutState","alignSelection","distributeSelection"];

var cached = null;

// Vencord's @webpack/common React binding is populated after plugin modules
// load, so the forwardRef wrapper must be created on first render, not at
// module evaluation time.
export function getCanvas() {
    if (cached) return cached;
    const T = R.forwardRef;
    const H = R.useImperativeHandle;
    const s = R.useLayoutEffect;
    const c = R.useRef;
    const w = R.createElement;
    cached = T(function Canvas({ className: m, style: y, ...u }, v) {
        let C = c(null), n = c(null), t = c(u);
        t.current = u;
        let S = c(null);
        if (!S.current) {
            let l = {};
            for (let o of k) l[o] = (...e) => {
                let i = n.current;
                if (!i) throw new Error(`Canvas is not mounted (${o})`);
                return i[o](...e);
            };
            S.current = l;
        }
        H(v, () => S.current, []);
        s(() => {
            let l = t.current, o = h(C.current, {
                ...l,
                onChange: (e, i) => t.current.onChange?.(e, i),
                get onCheckpoint() { return t.current.onCheckpoint; },
                onToolChange: e => t.current.onToolChange?.(e),
                onSelectionChange: e => t.current.onSelectionChange?.(e),
                onError: e => t.current.onError?.(e),
            });
            return n.current = o, () => {
                n.current = null;
                o.destroy();
            };
        }, []);
        let { theme: d, readOnly: p, tools: r } = u,
            g = d ? JSON.stringify(d) : "",
            f = typeof r == "string" ? r : r ? r.join() : "",
            a = c(false);
        s(() => { a.current && n.current?.setTheme(d); }, [g]);
        s(() => { a.current && n.current?.setReadOnly(p ?? false); }, [p]);
        s(() => { a.current && n.current?.setTools(r); }, [f]);
        s(() => (a.current = true, () => { a.current = false; }), []);
        return w("div", { ref: C, className: m, style: { width: "100%", height: "100%", ...y } });
    });
    return cached;
}
