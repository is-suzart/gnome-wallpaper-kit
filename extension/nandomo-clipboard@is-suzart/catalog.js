import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const GTK_EMOJI_DIR = '/usr/share/gtk-4.0/emoji';
const GTK_EMOJI_RESOURCE = '/org/gtk/libgtk/emoji';
const GTK_EMOJI_VARIANT = new GLib.VariantType('a(aussasasu)');

const PT_EMOJI_HINTS = [
    ['😀', 'sorriso feliz alegre'],
    ['😂', 'rindo chorar gargalhada'],
    ['🤣', 'gargalhada rindo rolando'],
    ['🥹', 'emocionado lagrimas'],
    ['😍', 'apaixonado amor coracao'],
    ['🥰', 'carinho amor coracoes'],
    ['😎', 'oculos escuros estiloso'],
    ['🤔', 'pensando duvida'],
    ['😅', 'alivio suor nervoso'],
    ['😭', 'chorando triste choro'],
    ['🙃', 'ponta cabeca ironia'],
    ['😴', 'sono dormindo cansado'],
    ['🫡', 'continencia respeito'],
    ['🤯', 'surpresa mente explodindo'],
    ['🙌', 'comemoracao celebracao'],
    ['👏', 'palmas aplausos'],
    ['👍', 'positivo curtir ok joinha'],
    ['👎', 'negativo nao'],
    ['👋', 'aceno oi tchau'],
    ['🙏', 'obrigado por favor rezando'],
    ['🤝', 'acordo aperto de mao'],
    ['💪', 'forca musculo'],
    ['❤️', 'coracao amor'],
    ['✨', 'brilho estrelas magia'],
    ['🔥', 'fogo quente top'],
    ['🎉', 'festa parabens comemoracao'],
    ['🚀', 'foguete lancamento'],
    ['✅', 'confirmado certo check'],
    ['❌', 'erro errado x'],
    ['👀', 'olhos olhando curioso'],
    ['💀', 'caveira morto'],
    ['🐱', 'gato gatinho'],
    ['🐶', 'cachorro cao'],
    ['☕', 'cafe bebida'],
    ['🍕', 'pizza comida'],
    ['🌈', 'arco iris'],
];

const KAOMOJI_CATEGORY_KEYWORDS = {
    aa: 'arte ascii art',
    animal: 'animal gato cachorro coelho cat dog bunny',
    bikkuri: 'surpresa susto surprise shock',
    chira: 'espiar olhando peek',
    copype: 'texto text',
    cry: 'triste chorar choro sad cry',
    cute: 'fofo fofura kawaii cute',
    egao: 'sorriso feliz smile happy',
    emoji: 'emoji',
    kirakira: 'brilho estrelas sparkles',
    mogumogu: 'comer comida eating',
    nadenade: 'carinho abraco pet hug',
    nageru: 'jogar mesa tableflip throw',
    nemui: 'sono dormir sleepy tired',
    okoru: 'raiva bravo furioso angry mad',
    otaku: 'otaku anime',
    ouen: 'torcida animo cheer',
    ryosangata: 'fofo cute',
    suki: 'amor coracao apaixonado love heart',
    taoreru: 'desmaio cansado faint',
    tehepero: 'travesso envergonhado playful',
    tereru: 'vergonha timido shy blush',
    ureshii: 'feliz alegre comemoracao happy joy',
};

export const KAOMOJI_CATEGORIES = [
    ['all', 'Todos'],
    ['happy', 'Feliz'],
    ['love', 'Amor'],
    ['cute', 'Fofo'],
    ['sad', 'Triste'],
    ['surprise', 'Surpresa'],
    ['angry', 'Raiva'],
    ['cat', 'Gatos'],
];

const MOOD_MAP = {
    ureshii: 'happy',
    egao: 'happy',
    ouen: 'happy',
    suki: 'love',
    nadenade: 'love',
    cute: 'cute',
    kirakira: 'cute',
    tereru: 'cute',
    tehepero: 'cute',
    ryosangata: 'cute',
    cry: 'sad',
    taoreru: 'sad',
    nemui: 'sad',
    bikkuri: 'surprise',
    okoru: 'angry',
    nageru: 'angry',
};

const SAD_TAGS = new Set(['しょんぼり', 'うつむき', 'がっくり', '悲しい', '涙', '泣く']);
const CAT_TAGS = new Set(['ねこ', '猫', 'ネコ']);

export const DEFAULT_RECENT_EMOJIS = ['😀', '😂', '❤️', '🔥', '👍', '✨', '🎉', '🙏'];
export const DEFAULT_RECENT_KAOMOJIS = [
    '¯\\_(ツ)_/¯',
    '(╯°□°)╯︵ ┻━┻',
    '( •̀ ω •́ )✧',
    '(^▽^)',
    '(≧▽≦)',
    '(=^･ω･^=)',
];

export function normalize(value) {
    return String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function matchesQuery(haystack, query) {
    const clean = normalize(query).trim();
    if (!clean) return true;
    const text = normalize(haystack);
    return clean.split(/\s+/).every(term => text.includes(term));
}

function loadSystemEmoji() {
    const rawLocale = GLib.get_language_names()[0] ?? '';
    const lang = rawLocale.split(/[_.@-]/)[0]?.toLowerCase() ?? '';
    if (!lang || lang === 'c' || lang === 'posix' || lang === 'en')
        return [];
    try {
        const resource = Gio.Resource.load(`${GTK_EMOJI_DIR}/${lang}.gresource`);
        const bytes = resource.lookup_data(`${GTK_EMOJI_RESOURCE}/${lang}.data`, Gio.ResourceLookupFlags.NONE);
        const variant = GLib.Variant.new_from_bytes(GTK_EMOJI_VARIANT, bytes, false);
        if (!variant.is_normal_form()) return [];
        const entries = new Map();
        for (const [codes, english, local, englishTags, localTags] of variant.deepUnpack()) {
            const value = String.fromCodePoint(...codes.filter(c => c !== 127995).map(c => c || 65039));
            if (!value) continue;
            const title = local || english || value;
            const search = normalize(`${value} ${title} ${english} ${englishTags.join(' ')} ${localTags.join(' ')}`);
            entries.set(value, {value, title, search});
        }
        return [...entries.values()];
    } catch {
        return [];
    }
}

export function createCatalogs(extensionDir) {
    let emojiCache = null;
    let kaomojiCache = null;

    function loadJson(filename) {
        const file = extensionDir.get_child('data').get_child(filename);
        const [, bytes] = file.load_contents(null);
        return JSON.parse(new TextDecoder().decode(bytes));
    }

    function getEmojis() {
        if (emojiCache) return emojiCache;
        const map = new Map();
        for (const [value, name] of loadJson('emoji.json')) {
            map.set(value, {
                value,
                title: name,
                search: normalize(`${value} ${name}`),
            });
        }
        for (const entry of loadSystemEmoji()) {
            const existing = map.get(entry.value);
            if (existing) {
                existing.title = entry.title;
                existing.search = `${existing.search} ${entry.search}`;
            } else {
                map.set(entry.value, entry);
            }
        }
        for (const [value, hints] of PT_EMOJI_HINTS) {
            const existing = map.get(value);
            if (existing) existing.search = `${existing.search} ${normalize(hints)}`;
        }
        emojiCache = [...map.values()];
        return emojiCache;
    }

    function getKaomojis() {
        if (kaomojiCache) return kaomojiCache;
        const map = new Map();
        for (const {text, tags = [], reading = [], categories = []} of loadJson('kaomoji.json')) {
            const entry = map.get(text) ?? {keywords: new Set(), moods: new Set()};
            for (const term of [...tags, ...reading])
                entry.keywords.add(term);
            for (const cat of categories) {
                entry.keywords.add(KAOMOJI_CATEGORY_KEYWORDS[cat] ?? cat);
                if (MOOD_MAP[cat]) entry.moods.add(MOOD_MAP[cat]);
            }
            if (tags.some(tag => SAD_TAGS.has(tag))) entry.moods.add('sad');
            if (tags.some(tag => CAT_TAGS.has(tag)) || reading.some(r => CAT_TAGS.has(r)))
                entry.moods.add('cat');
            map.set(text, entry);
        }
        const kaomojiTier = value => {
            if (value.includes('\n')) return 2;
            const hasFace = /[()（）]/.test(value);
            if (hasFace && value.length >= 5 && value.length <= 16) return 0;
            return 1;
        };
        kaomojiCache = [...map.entries()]
            .sort(([a], [b]) => {
                const ta = kaomojiTier(a);
                const tb = kaomojiTier(b);
                if (ta !== tb) return ta - tb;
                return a.length - b.length;
            })
            .map(([value, {keywords, moods}]) => ({
                value,
                singleLine: !value.includes('\n'),
                moods: moods.size ? moods : new Set(['other']),
                search: normalize(`${value} ${[...keywords].join(' ')}`),
            }));
        return kaomojiCache;
    }

    return {
        getEmojis,
        getKaomojis,
        clear() {
            emojiCache = null;
            kaomojiCache = null;
        },
    };
}
