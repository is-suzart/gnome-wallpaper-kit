export const MAX_IMAGES = 2000;
export const IMAGE_PATTERN = /\.(png|jpe?g|webp)$/i;

export function position(index, length) {
    return length ? Math.max(0, Math.min(index, length - 1)) : -1;
}

export function neighbours(index, length) {
    const start = Math.max(0, index - 3);
    return Array.from({length: Math.min(length, index + 4) - start}, (_, n) => start + n);
}

export function geometry(distance, width, height) {
    const cardHeight = Math.min(480, height * 0.85);
    const cardWidth = Math.min(340, width * 0.255);
    const scale = Math.max(0.64, 1 - Math.abs(distance) * 0.14);
    return {
        x: width / 2 - cardWidth * scale / 2 + distance * cardWidth * 0.69,
        y: (height - cardHeight * scale) / 2,
        width: cardWidth * scale, height: cardHeight * scale, scale: 1,
        opacity: Math.round(255 * Math.max(0.32, 1 - Math.abs(distance) * 0.22)),
    };
}
