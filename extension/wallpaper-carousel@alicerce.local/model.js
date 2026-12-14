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
    const cardHeight = Math.min(212, Math.max(130, Math.round(height * 0.86)));
    const cardWidth = Math.min(344, Math.max(200, Math.round(Math.min(cardHeight * 1.6, width * 0.34))));
    const scale = Math.max(0.68, 1 - Math.abs(distance) * 0.14);
    const w = Math.round(cardWidth * scale);
    const h = Math.round(cardHeight * scale);
    return {
        x: Math.round(width / 2 - w / 2 + distance * cardWidth * 0.68),
        y: Math.round((height - h) / 2),
        width: w,
        height: h,
        scale: 1,
        opacity: Math.round(255 * Math.max(0.30, 1 - Math.abs(distance) * 0.28)),
    };
}
