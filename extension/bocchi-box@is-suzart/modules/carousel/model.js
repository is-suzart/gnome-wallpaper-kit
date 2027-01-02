export const MAX_IMAGES = 2000;
export const IMAGE_PATTERN = /\.(png|jpe?g|webp)$/i;

export function position(index, length) {
    return length ? Math.max(0, Math.min(index, length - 1)) : -1;
}

export function neighbours(index, length) {
    const start = Math.max(0, index - 2);
    return Array.from({length: Math.min(length, index + 3) - start}, (_, n) => start + n);
}

export function geometry(distance, width, height) {
    // Leave generous vertical breathing room (44px) for the active Bocchi Halo aura & flare wave
    const cardHeight = Math.min(204, Math.max(136, Math.round(height - 44)));
    const cardWidth = Math.min(364, Math.max(210, Math.round(Math.min(cardHeight * 1.72, width * 0.37))));
    const scale = Math.max(0.70, 1 - Math.abs(distance) * 0.14);
    const w = Math.round(cardWidth * scale);
    const h = Math.round(cardHeight * scale);
    return {
        x: Math.round(width / 2 - w / 2 + distance * cardWidth * 0.67),
        y: Math.round((height - h) / 2),
        width: w,
        height: h,
        scale: 1,
        opacity: distance === 0
            ? 255
            : Math.round(255 * Math.max(0.32, 1 - Math.abs(distance) * 0.32)),
    };
}
