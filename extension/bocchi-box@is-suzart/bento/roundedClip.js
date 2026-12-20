import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

const ROUNDED_DECL = `
uniform vec2 u_size;
uniform vec2 u_target;
uniform float u_radius;
`;

const ROUNDED_POST = `
vec2 size = max(u_size, vec2(1.0));
vec2 target = max(u_target, size);
vec2 pad = (target - size) * 0.5;
vec2 pos = cogl_tex_coord_in[0].xy * target - pad;
float r = min(u_radius, min(size.x, size.y) * 0.5);
vec2 q = abs(pos - size * 0.5) - size * 0.5 + vec2(r);
float dist = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;
float cov = 1.0 - smoothstep(-0.75, 0.75, dist);
cogl_color_out *= cov;
`;

const EXT_TAG = (import.meta.url.match(/\/extensions\/([^/]+)\//)?.[1] ?? 'shared')
    .replace(/[^A-Za-z0-9]/g, '_');

export const RoundedClipEffect = GObject.registerClass({
    GTypeName: `BocchiRoundedClip_${EXT_TAG}`,
}, class RoundedClipEffect extends Clutter.ShaderEffect {
    _init(radius = 16) {
        super._init();
        this._radius = Math.max(0, Number(radius) || 0);
    }

    get radius() {
        return this._radius;
    }

    set radius(value) {
        const next = Math.max(0, Number(value) || 0);
        if (next === this._radius)
            return;
        this._radius = next;
        this.queue_repaint();
    }

    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, ROUNDED_DECL, ROUNDED_POST);
    }

    vfunc_paint_target(...args) {
        const actor = this.get_actor();
        let w = 1.0;
        let h = 1.0;
        if (actor) {
            const box = actor.get_allocation_box();
            w = Math.max(1.0, box.get_width());
            h = Math.max(1.0, box.get_height());
        }
        let tw = w;
        let th = h;
        try {
            const [ok, rw, rh] = this.get_target_size();
            if (ok && rw > 0 && rh > 0) {
                tw = rw;
                th = rh;
            }
        } catch {
            // Fall back to allocation box.
        }
        this.set_uniform_float('u_size', 2, [w, h]);
        this.set_uniform_float('u_target', 2, [tw, th]);
        this.set_uniform_float('u_radius', 1, [this._radius]);
        super.vfunc_paint_target(...args);
    }
});
