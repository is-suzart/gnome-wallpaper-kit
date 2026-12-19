import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {TabIndicator} from '../../bento/tabIndicator.js';
import {animateSwap, bindTactileButton} from '../../bento/tactile.js';
import {
    bocchiAccentCardCss,
    bocchiCardCss,
    contrastOnHex,
    hexToRgb,
    hexToRgbaCss,
} from '../../palette.js';
import {
    formatBytesCompact,
    formatSpeed,
    formatUptime,
} from './systemService.js';

const RESOURCES_DESKTOP_IDS = [
    'org.gnome.Resources.desktop',
    'net.nokyan.Resources.desktop',
    'io.missioncenter.MissionCenter.desktop',
    'org.gnome.SystemMonitor.desktop',
    'gnome-system-monitor.desktop',
];

const GRAPH_W = 285;
const GRAPH_H = 54;
const MAX_APPS = 4;

function drawSparkline(area, seriesList, maxVal, palette) {
    const cr = area.get_context();
    const [w, h] = area.get_surface_size();
    const padX = 2;
    const padTop = 5;
    const padBot = 3;
    const plotW = Math.max(10, w - padX * 2);
    const plotH = Math.max(10, h - padTop - padBot);

    const [fr, fg, fb] = hexToRgb(palette.fg);
    // Subtle horizontal reference grid lines (33% and 66%)
    cr.setLineWidth(1);
    cr.setSourceRGBA(fr, fg, fb, palette.light ? 0.08 : 0.06);
    for (const frac of [0.33, 0.66]) {
        const gy = Math.round(padTop + plotH * frac) + 0.5;
        cr.moveTo(padX, gy);
        cr.lineTo(w - padX, gy);
        cr.stroke();
    }

    const safeMax = Math.max(1, maxVal);

    for (const s of seriesList) {
        const data = s.data;
        if (!data || !data.length)
            continue;

        const [r, g, b] = hexToRgb(s.color);
        const count = data.length;
        const pts = [];

        if (count === 1) {
            const v = Math.max(0, Math.min(safeMax, data[0]));
            const y = padTop + plotH * (1 - v / safeMax);
            pts.push({x: padX, y}, {x: w - padX, y});
        } else {
            const stepX = plotW / Math.max(1, count - 1);
            for (let i = 0; i < count; i++) {
                const v = Math.max(0, Math.min(safeMax, data[i]));
                pts.push({
                    x: padX + i * stepX,
                    y: padTop + plotH * (1 - v / safeMax),
                });
            }
        }

        // Build smooth quadratic midpoint curve path
        const tracePath = () => {
            cr.moveTo(pts[0].x, pts[0].y);
            if (pts.length === 2) {
                cr.lineTo(pts[1].x, pts[1].y);
                return;
            }
            for (let i = 1; i < pts.length - 1; i++) {
                const midX = (pts[i].x + pts[i + 1].x) / 2;
                const midY = (pts[i].y + pts[i + 1].y) / 2;
                cr.curveTo(pts[i].x, pts[i].y, pts[i].x, pts[i].y, midX, midY);
            }
            const last = pts[pts.length - 1];
            cr.lineTo(last.x, last.y);
        };

        // Gradient area fill under curve
        if (s.fill) {
            cr.save();
            tracePath();
            const last = pts[pts.length - 1];
            cr.lineTo(last.x, h - padBot);
            cr.lineTo(pts[0].x, h - padBot);
            cr.closePath();
            const grad = new Cairo.LinearGradient(0, padTop, 0, h - padBot);
            grad.addColorStopRGBA(0, r, g, b, palette.light ? 0.28 : 0.32);
            grad.addColorStopRGBA(1, r, g, b, 0.02);
            cr.setSource(grad);
            cr.fill();
            cr.restore();
        }

        // Crisp stroke
        cr.save();
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setLineWidth(s.width ?? 2.1);
        cr.setSourceRGBA(r, g, b, s.alpha ?? 0.96);
        tracePath();
        cr.stroke();
        cr.restore();

        // Live endpoint dot
        if (s.dot !== false) {
            const last = pts[pts.length - 1];
            cr.arc(last.x, last.y, 2.7, 0, Math.PI * 2);
            cr.setSourceRGBA(r, g, b, 1.0);
            cr.fill();
        }
    }

    cr.$dispose();
}

function launchResourcesApp(closeMenu) {
    const appSys = Shell.AppSystem.get_default();
    for (const id of RESOURCES_DESKTOP_IDS) {
        const app = appSys.lookup_app(id);
        if (app) {
            closeMenu?.();
            app.activate();
            return;
        }
    }
    try {
        closeMenu?.();
        Gio.Subprocess.new(['resources'], Gio.SubprocessFlags.NONE);
    } catch {
        try {
            Gio.Subprocess.new(['gnome-system-monitor'], Gio.SubprocessFlags.NONE);
        } catch {
            // No monitor binary installed.
        }
    }
}

export class SystemView {
    constructor(service, palette, closeMenu) {
        this._service = service;
        this._palette = palette;
        this._closeMenu = closeMenu;
        this._sortBy = 'cpu'; // 'cpu' | 'ram'
        this._visible = false;
        this._appSys = Shell.AppSystem.get_default();

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-sys-root',
            width: 636,
            x_expand: true,
        });

        this._buildHeader();
        this._buildGraphsGrid();
        this._buildBottomRow();

        this.applyPalette(palette);
        this.update(this._service.state);
    }

    _buildHeader() {
        const header = new St.BoxLayout({
            style_class: 'bi-sys-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._osIcon = new St.Icon({
            icon_name: 'computer-symbolic',
            icon_size: 14,
            style_class: 'bi-sys-os-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._metaLabel = new St.Label({
            text: '',
            style_class: 'bi-sys-meta',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._metaLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        const resBox = new St.BoxLayout({
            style_class: 'bi-sys-res-inner',
            y_align: Clutter.ActorAlign.CENTER,
        });
        resBox.add_child(new St.Label({
            text: 'Recursos',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        resBox.add_child(new St.Icon({
            icon_name: 'go-next-symbolic',
            icon_size: 12,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._resourcesBtn = bindTactileButton(new St.Button({
            style_class: 'bi-sys-res-btn',
            can_focus: true,
            accessible_name: 'Abrir aplicativo Recursos',
            child: resBox,
        }), {hoverScale: 1.04, pressScale: 0.95});
        this._resourcesBtn.connect('clicked', () => launchResourcesApp(this._closeMenu));

        header.add_child(this._osIcon);
        header.add_child(this._metaLabel);
        header.add_child(this._resourcesBtn);
        this.actor.add_child(header);
    }

    _makeMetricCard({icon, title, hasSecondLine = false}) {
        const card = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-sys-card',
            x_expand: true,
        });

        const top = new St.BoxLayout({
            style_class: 'bi-sys-card-top',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const iconActor = new St.Icon({
            icon_name: icon,
            icon_size: 14,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const titleLbl = new St.Label({
            text: title,
            style_class: 'bi-sys-card-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const badgeLbl = new St.Label({
            text: '',
            style_class: 'bi-sys-card-badge',
            y_align: Clutter.ActorAlign.CENTER,
        });
        top.add_child(iconActor);
        top.add_child(titleLbl);
        top.add_child(badgeLbl);
        card.add_child(top);

        const valueRow = new St.BoxLayout({
            style_class: 'bi-sys-val-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.END,
        });
        const valueLbl = new St.Label({
            text: '0%',
            style_class: 'bi-sys-value',
            x_expand: true,
            y_align: Clutter.ActorAlign.END,
        });
        const subLbl = new St.Label({
            text: '',
            style_class: 'bi-sys-sub',
            y_align: Clutter.ActorAlign.END,
            visible: hasSecondLine,
        });
        valueRow.add_child(valueLbl);
        valueRow.add_child(subLbl);
        card.add_child(valueRow);

        const canvas = new St.DrawingArea({
            width: GRAPH_W,
            height: GRAPH_H,
            style_class: 'bi-sys-canvas',
            x_expand: true,
        });
        card.add_child(canvas);

        return {card, iconActor, titleLbl, badgeLbl, valueLbl, subLbl, canvas};
    }

    _buildGraphsGrid() {
        const gridLayout = new Clutter.GridLayout({
            column_homogeneous: true,
            column_spacing: 10,
            row_spacing: 10,
        });
        const grid = new St.Widget({
            layout_manager: gridLayout,
            x_expand: true,
        });

        // 1. CPU Hero Card (accent tint)
        this._cpuCard = this._makeMetricCard({
            icon: 'cpu-symbolic',
            title: 'CPU',
            hasSecondLine: false,
        });
        this._cpuCard.canvas.connect('repaint', area => {
            drawSparkline(area, [{
                data: this._service.state.cpuHistory,
                color: this._palette.accent,
                fill: true,
                width: 2.2,
            }], 100, this._palette);
        });

        // 2. GPU Card (busy% + VRAM + temp)
        this._gpuCard = this._makeMetricCard({
            icon: 'video-display-symbolic',
            title: 'GPU',
            hasSecondLine: true,
        });
        this._gpuCard.canvas.connect('repaint', area => {
            drawSparkline(area, [{
                data: this._service.state.gpuHistory,
                color: this._palette.secondary,
                fill: true,
                width: 2.2,
            }], 100, this._palette);
        });

        // 3. Memory Card (RAM + Swap)
        this._ramCard = this._makeMetricCard({
            icon: 'media-memory-symbolic',
            title: 'Memória',
            hasSecondLine: true,
        });
        this._ramCard.canvas.connect('repaint', area => {
            drawSparkline(area, [{
                data: this._service.state.ramHistory,
                color: this._palette.accentSoft,
                fill: true,
                width: 2.2,
            }], 100, this._palette);
        });

        // 4. Network Card (dual Download + Upload)
        this._netCard = this._makeMetricCard({
            icon: 'network-wired-symbolic',
            title: 'Rede',
            hasSecondLine: true,
        });
        this._netCard.canvas.connect('repaint', area => {
            const rx = this._service.state.rxHistory;
            const tx = this._service.state.txHistory;
            const peak = Math.max(64 * 1024, ...rx, ...tx) * 1.15;
            drawSparkline(area, [
                {data: rx, color: this._palette.accent, fill: true, width: 2.1},
                {data: tx, color: this._palette.secondary, fill: false, width: 1.7, alpha: 0.88, dot: false},
            ], peak, this._palette);
        });

        gridLayout.attach(this._cpuCard.card, 0, 0, 1, 1);
        gridLayout.attach(this._gpuCard.card, 1, 0, 1, 1);
        gridLayout.attach(this._ramCard.card, 0, 1, 1, 1);
        gridLayout.attach(this._netCard.card, 1, 1, 1, 1);

        this.actor.add_child(grid);
    }

    _buildBottomRow() {
        const bottomLayout = new Clutter.GridLayout({
            column_homogeneous: true,
            column_spacing: 10,
        });
        const row = new St.Widget({
            layout_manager: bottomLayout,
            style_class: 'bi-sys-bottom',
            x_expand: true,
        });

        // Left: Disks Bento Card (aligned 50/50 with CPU/Memory column above)
        this._diskCard = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-sys-disk-card',
            x_expand: true,
            y_align: Clutter.ActorAlign.FILL,
        });
        const diskHead = new St.BoxLayout({
            style_class: 'bi-sys-card-top',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._diskIcon = new St.Icon({
            icon_name: 'drive-harddisk-symbolic',
            icon_size: 14,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._diskTitle = new St.Label({
            text: 'Armazenamento',
            style_class: 'bi-sys-card-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._diskTemp = new St.Label({
            text: '',
            style_class: 'bi-sys-card-badge',
            y_align: Clutter.ActorAlign.CENTER,
        });
        diskHead.add_child(this._diskIcon);
        diskHead.add_child(this._diskTitle);
        diskHead.add_child(this._diskTemp);
        this._diskCard.add_child(diskHead);

        this._disksBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-sys-disks-list',
            x_expand: true,
        });
        this._diskCard.add_child(this._disksBox);
        bottomLayout.attach(this._diskCard, 0, 0, 1, 1);

        // Right: Top Apps Bento Card (Top 4 grouped + CPU/RAM sort pill)
        this._appsCard = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-sys-apps-card',
            x_expand: true,
            y_align: Clutter.ActorAlign.FILL,
        });
        const appsHead = new St.BoxLayout({
            style_class: 'bi-sys-card-top',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._appsIcon = new St.Icon({
            icon_name: 'view-app-grid-symbolic',
            icon_size: 14,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._appsTitle = new St.Label({
            text: 'Principais apps',
            style_class: 'bi-sys-card-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._sortTrack = new St.Bin({
            style_class: 'bi-sys-sort-track',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const sortBox = new St.BoxLayout({
            style_class: 'bi-sys-sort-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._sortCpuBtn = bindTactileButton(new St.Button({
            label: 'CPU',
            style_class: 'bi-sys-sort-pill',
            can_focus: true,
        }), {hoverScale: 1.04, pressScale: 0.94});
        this._sortCpuBtn.connect('clicked', () => {
            if (this._sortBy === 'cpu') return;
            this._sortBy = 'cpu';
            this._syncSortPills(true);
            this._renderApps(this._service.state.apps);
            animateSwap(this._appsBox, -1, {distance: 10, duration: 160});
        });
        this._sortRamBtn = bindTactileButton(new St.Button({
            label: 'RAM',
            style_class: 'bi-sys-sort-pill',
            can_focus: true,
        }), {hoverScale: 1.04, pressScale: 0.94});
        this._sortRamBtn.connect('clicked', () => {
            if (this._sortBy === 'ram') return;
            this._sortBy = 'ram';
            this._syncSortPills(true);
            this._renderApps(this._service.state.apps);
            animateSwap(this._appsBox, 1, {distance: 10, duration: 160});
        });
        sortBox.add_child(this._sortCpuBtn);
        sortBox.add_child(this._sortRamBtn);
        this._sortIndicator = new TabIndicator(sortBox);
        this._sortTrack.set_child(this._sortIndicator.actor);

        appsHead.add_child(this._appsIcon);
        appsHead.add_child(this._appsTitle);
        appsHead.add_child(this._sortTrack);
        this._appsCard.add_child(appsHead);

        this._appsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'bi-sys-apps-list',
            x_expand: true,
        });
        this._appsCard.add_child(this._appsBox);
        bottomLayout.attach(this._appsCard, 1, 0, 1, 1);

        this.actor.add_child(row);
    }

    _syncSortPills(animate = false) {
        const pal = this._palette;
        if (!pal) return;
        const onStyle = `background-color: transparent; color: ${contrastOnHex(pal.accent)}; border: none;`;
        const offStyle = `background-color: transparent; color: ${pal.muted}; border: none;`;
        this._sortCpuBtn.set_style(this._sortBy === 'cpu' ? onStyle : offStyle);
        this._sortRamBtn.set_style(this._sortBy === 'ram' ? onStyle : offStyle);
        this._sortTrack?.set_style(
            `background-color: ${hexToRgbaCss(pal.fg, pal.light ? 0.06 : 0.06)}; ` +
            `border: 1px solid ${hexToRgbaCss(pal.fg, pal.light ? 0.09 : 0.08)};`
        );
        this._sortIndicator?.setColor(pal.accent);
        const target = this._sortBy === 'cpu' ? this._sortCpuBtn : this._sortRamBtn;
        this._sortIndicator?.select(target, animate);
    }

    _resolveAppIcon(appEntry) {
        if (appEntry.desktop) {
            const shellApp = this._appSys.lookup_app(appEntry.desktop);
            if (shellApp) {
                const gicon = shellApp.get_icon();
                if (gicon)
                    return new St.Icon({gicon, icon_size: 16, y_align: Clutter.ActorAlign.CENTER});
            }
        }
        return new St.Icon({
            icon_name: appEntry.icon || 'application-x-executable-symbolic',
            icon_size: 15,
            y_align: Clutter.ActorAlign.CENTER,
        });
    }

    _renderDisks(disks) {
        const pal = this._palette;
        this._disksBox.destroy_all_children();
        if (!disks || !disks.length) {
            const empty = new St.Label({text: 'Lendo discos…', style_class: 'bi-sys-empty'});
            empty.set_style(`color: ${pal.muted};`);
            this._disksBox.add_child(empty);
            return;
        }

        const trackBg = hexToRgbaCss(pal.fg, pal.light ? 0.10 : 0.10);
        for (const d of disks) {
            const item = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'bi-sys-disk-item',
                x_expand: true,
            });
            const row = new St.BoxLayout({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            const nameLbl = new St.Label({
                text: d.label,
                style_class: 'bi-sys-disk-name',
                x_expand: true,
            });
            nameLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            nameLbl.set_style(`color: ${pal.fg};`);

            const pctLbl = new St.Label({
                text: `${Math.round(d.pct)}%`,
                style_class: 'bi-sys-disk-pct',
            });
            const barColor = d.pct >= 85 ? pal.secondary : pal.accent;
            pctLbl.set_style(`color: ${barColor};`);

            row.add_child(nameLbl);
            row.add_child(pctLbl);
            item.add_child(row);

            // Progress bar track + fill (matches GRAPH_W inside the 50% column)
            const trackW = GRAPH_W;
            const fillW = Math.max(6, Math.round((trackW * Math.min(100, d.pct)) / 100));
            const track = new St.Widget({
                layout_manager: new Clutter.FixedLayout(),
                style_class: 'bi-sys-disk-track',
                width: trackW,
                height: 6,
            });
            track.set_style(`background-color: ${trackBg};`);
            const fill = new St.Widget({
                style_class: 'bi-sys-disk-fill',
                width: fillW,
                height: 6,
            });
            fill.set_position(0, 0);
            fill.set_style(`background-color: ${barColor};`);
            track.add_child(fill);
            item.add_child(track);

            const subLbl = new St.Label({
                text: `${formatBytesCompact(d.used)} / ${formatBytesCompact(d.total)} · ${formatBytesCompact(d.avail)} livre`,
                style_class: 'bi-sys-disk-sub',
            });
            subLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            subLbl.set_style(`color: ${pal.muted};`);
            item.add_child(subLbl);

            this._disksBox.add_child(item);
        }
    }

    _renderApps(apps) {
        const pal = this._palette;
        this._appsBox.destroy_all_children();
        if (!apps || !apps.length) {
            const empty = new St.Label({text: 'Analisando processos…', style_class: 'bi-sys-empty'});
            empty.set_style(`color: ${pal.muted};`);
            this._appsBox.add_child(empty);
            return;
        }

        const sorted = [...apps].sort((a, b) => {
            if (this._sortBy === 'ram')
                return b.rssBytes - a.rssBytes || b.cpuPct - a.cpuPct;
            return b.cpuPct - a.cpuPct || b.rssBytes - a.rssBytes;
        }).slice(0, MAX_APPS);

        const rowBg = hexToRgbaCss(pal.fg, pal.light ? 0.04 : 0.04);
        for (const app of sorted) {
            const row = new St.BoxLayout({
                style_class: 'bi-sys-app-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            row.set_style(`background-color: ${rowBg};`);

            const icon = this._resolveAppIcon(app);
            if (!icon.gicon)
                icon.set_style(`color: ${pal.accent};`);

            const labelText = app.count > 1 ? `${app.name} (${app.count})` : app.name;
            const nameLbl = new St.Label({
                text: labelText,
                style_class: 'bi-sys-app-name',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            nameLbl.set_style(`color: ${pal.fg};`);

            const cpuLbl = new St.Label({
                text: `${app.cpuPct.toFixed(1)}%`,
                style_class: 'bi-sys-app-cpu',
                y_align: Clutter.ActorAlign.CENTER,
            });
            cpuLbl.set_style(`color: ${this._sortBy === 'cpu' ? pal.accent : pal.muted};`);

            const ramLbl = new St.Label({
                text: formatBytesCompact(app.rssBytes),
                style_class: 'bi-sys-app-ram',
                y_align: Clutter.ActorAlign.CENTER,
            });
            ramLbl.set_style(`color: ${this._sortBy === 'ram' ? pal.accent : pal.muted};`);

            row.add_child(icon);
            row.add_child(nameLbl);
            row.add_child(cpuLbl);
            row.add_child(ramLbl);
            this._appsBox.add_child(row);
        }
    }

    update(state) {
        if (!state) return;

        // Header metadata
        const parts = [state.host, state.osName];
        if (state.uptimeSec > 0) parts.push(`Uptime ${formatUptime(state.uptimeSec)}`);
        if (state.procCount > 0) parts.push(`${state.procCount} procs`);
        this._metaLabel.text = parts.join(' · ');

        // CPU
        this._cpuCard.valueLbl.text = `${state.cpuPct.toFixed(1)}%`;
        this._cpuCard.badgeLbl.text = state.cpuTempC !== null ? `${state.cpuTempC}°C` : '';
        this._cpuCard.canvas.queue_repaint();

        // GPU
        if (state.gpuAvailable) {
            this._gpuCard.valueLbl.text = `${Math.round(state.gpuPct)}%`;
            this._gpuCard.badgeLbl.text = state.gpuTempC !== null ? `${state.gpuTempC}°C` : '';
            this._gpuCard.subLbl.text = state.vramTotal > 0
                ? `VRAM ${formatBytesCompact(state.vramUsed)} / ${formatBytesCompact(state.vramTotal)}`
                : state.gpuLabel;
        } else {
            this._gpuCard.valueLbl.text = '—';
            this._gpuCard.badgeLbl.text = '';
            this._gpuCard.subLbl.text = 'Sem sensor GPU';
        }
        this._gpuCard.canvas.queue_repaint();

        // RAM
        this._ramCard.valueLbl.text = state.ramTotal > 0
            ? `${formatBytesCompact(state.ramUsed)} / ${formatBytesCompact(state.ramTotal)}`
            : '—';
        this._ramCard.badgeLbl.text = `${Math.round(state.ramPct)}%`;
        this._ramCard.subLbl.text = state.swapTotal > 0
            ? `Swap ${formatBytesCompact(state.swapUsed)}`
            : '';
        this._ramCard.canvas.queue_repaint();

        // Network
        this._netCard.iconActor.icon_name = state.netIface?.startsWith('wl')
            ? 'network-wireless-symbolic'
            : 'network-wired-symbolic';
        this._netCard.badgeLbl.text = state.netIface || '';
        this._netCard.valueLbl.text = `↓ ${formatSpeed(state.netRxBps)}`;
        this._netCard.subLbl.text = `↑ ${formatSpeed(state.netTxBps)}`;
        this._netCard.canvas.queue_repaint();

        // Storage & Top Apps
        this._diskTemp.text = state.nvmeTempC !== null ? `NVMe ${state.nvmeTempC}°C` : '';
        this._renderDisks(state.disks);
        this._renderApps(state.apps);
    }

    setVisible(visible) {
        this._visible = visible;
        this._service.setActive(visible);
        if (visible) {
            this.update(this._service.state);
            this._sortIndicator?.syncAfterLayout();
        }
    }

    applyPalette(palette) {
        this._palette = palette;
        const cardCss = bocchiCardCss(palette);

        this._osIcon.set_style(`color: ${palette.accent};`);
        this._metaLabel.set_style(`color: ${palette.muted};`);
        this._resourcesBtn.set_style(
            `background-color: ${hexToRgbaCss(palette.cardAlt, palette.light ? 0.90 : 0.80)}; ` +
            `color: ${palette.fg}; border: none;`
        );

        // Hero CPU card uses subtle OKLCH accent tint; other 3 graph cards use standard Bento card
        this._cpuCard.card.set_style(bocchiAccentCardCss(palette));
        this._gpuCard.card.set_style(cardCss);
        this._ramCard.card.set_style(cardCss);
        this._netCard.card.set_style(cardCss);

        const metricCards = [
            {c: this._cpuCard, accent: palette.accent},
            {c: this._gpuCard, accent: palette.secondary},
            {c: this._ramCard, accent: palette.accentSoft},
            {c: this._netCard, accent: palette.accent},
        ];
        for (const {c, accent} of metricCards) {
            c.iconActor.set_style(`color: ${accent};`);
            c.titleLbl.set_style(`color: ${palette.muted};`);
            c.badgeLbl.set_style(`color: ${palette.muted};`);
            c.valueLbl.set_style(`color: ${palette.fg};`);
            c.subLbl.set_style(`color: ${palette.muted};`);
            c.canvas.queue_repaint();
        }
        // Color upload rate gently with secondary to match chart legend
        this._netCard.subLbl.set_style(`color: ${palette.secondary};`);

        this._diskCard.set_style(cardCss);
        this._diskIcon.set_style(`color: ${palette.accent};`);
        this._diskTitle.set_style(`color: ${palette.muted};`);
        this._diskTemp.set_style(`color: ${palette.muted};`);

        this._appsCard.set_style(cardCss);
        this._appsIcon.set_style(`color: ${palette.accent};`);
        this._appsTitle.set_style(`color: ${palette.muted};`);
        this._syncSortPills();

        this._renderDisks(this._service.state.disks);
        this._renderApps(this._service.state.apps);
    }

    destroy() {
        this._sortIndicator?.destroy();
        this._sortIndicator = null;
        this.setVisible(false);
        this.actor?.destroy();
        this.actor = null;
    }
}
