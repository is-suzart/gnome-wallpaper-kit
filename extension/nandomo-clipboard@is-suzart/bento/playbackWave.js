import Cairo from 'gi://cairo';

export const TRACK_PADDING = 8;

function roundedRect(cr, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
    cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
    cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
    cr.arc(x + rad, y + rad, rad, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

export function drawPlaybackWave(area, {accent, phase, playing}) {
    const cr = area.get_context();
    const [w, h] = area.get_surface_size();
    const mid = h / 2;
    const pad = TRACK_PADDING;
    const trackW = Math.max(0, w - pad * 2);
    const thumbX = pad + trackW * area.value;
    const [ar, ag, ab] = accent;

    // Unplayed track (right of thumb)
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineWidth(2.6);
    cr.setSourceRGBA(1, 1, 1, 0.28);
    cr.moveTo(Math.min(thumbX + 4, pad + trackW), mid);
    cr.lineTo(pad + trackW, mid);
    cr.stroke();

    // Played wavy squiggle (left of thumb) with smoothstep taper at both ends
    if (thumbX > pad + 2) {
        const amp = playing ? 4.2 : 1.8;
        const freq = 0.24;
        cr.setLineWidth(2.8);
        cr.setSourceRGBA(ar, ag, ab, 0.98);
        cr.moveTo(pad, mid);
        const endX = Math.max(pad, thumbX - 5);
        for (let x = pad + 1; x <= endX; x += 1) {
            const tIn = Math.min(1, (x - pad) / 16);
            const tOut = Math.min(1, (endX - x) / 12);
            const t = Math.min(tIn, tOut);
            const env = t * t * (3 - 2 * t);
            const y = mid + Math.sin((x - pad) * freq - phase) * amp * env;
            cr.lineTo(x, y);
        }
        cr.stroke();
    }

    // Vertical pill thumb handle (Dux Shell / Material 3 style)
    roundedRect(cr, thumbX - 2, mid - 8, 4, 16, 2);
    cr.setSourceRGBA(ar, ag, ab, 1.0);
    cr.fill();
    roundedRect(cr, thumbX - 1, mid - 6, 2, 12, 1);
    cr.setSourceRGBA(1, 1, 1, 0.55);
    cr.fill();

    if (area.has_key_focus()) {
        roundedRect(cr, 1, 1, w - 2, h - 2, 5);
        cr.setSourceRGBA(ar, ag, ab, 0.85);
        cr.setLineWidth(1);
        cr.stroke();
    }
    cr.$dispose();
}

