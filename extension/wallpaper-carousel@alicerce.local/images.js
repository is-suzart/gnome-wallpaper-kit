import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Cogl from 'gi://Cogl';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

Gio._promisify(Gio.File.prototype, 'read_async', 'read_finish');
Gio._promisify(GdkPixbuf.Pixbuf, 'new_from_stream_at_scale_async', 'new_from_stream_finish');

export async function loadPreview(file, cancellable, width = 720, height = 560) {
    const stream = await file.read_async(GLib.PRIORITY_DEFAULT, cancellable);
    try {
        return await GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
            stream, width, height, true, cancellable);
    } finally {
        stream.close(null);
    }
}

export function imageContent(pixbuf) {
    const context = global.stage.context.get_backend().get_cogl_context();
    const content = new St.ImageContent({
        preferred_width: pixbuf.width,
        preferred_height: pixbuf.height,
    });
    content.set_bytes(context, pixbuf.read_pixel_bytes(),
        pixbuf.has_alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
        pixbuf.width, pixbuf.height, pixbuf.rowstride);
    return content;
}

export function imageActor(pixbuf, width, height) {
    const ratio = width / height;
    const cropWidth = Math.min(pixbuf.width, Math.round(pixbuf.height * ratio));
    const cropHeight = Math.min(pixbuf.height, Math.round(pixbuf.width / ratio));
    const cropped = pixbuf.new_subpixbuf(Math.floor((pixbuf.width - cropWidth) / 2),
        Math.floor((pixbuf.height - cropHeight) / 2), cropWidth, cropHeight);
    return new Clutter.Actor({
        width, height, x_expand: true, y_expand: true,
        content: imageContent(cropped),
        content_gravity: Clutter.ContentGravity.RESIZE_FILL,
    });
}
