import { readFile, writeFile } from 'node:fs/promises';
import Parser from 'rss-parser';
import * as cheerio from 'cheerio';

/**
 * шлях до файлу БД, обчислений відносно цього скрипта
 */
const LIBRARY_PATH = new URL('../data/library.json', import.meta.url);

/**
 * чесний спільний заголовок User-Agent для всіх HTTP-запитів (і RSS, і HTML)
 */
const USER_AGENT = 'BradburyChallenge/1.0 (https://github.com/kira-hadetska/bradbury-challenge)';

/**
 * єдиний список джерел за категоріями;
 * type: 'rss' потребує name та url;
 * type: 'html' потребує name, url та selector (CSS-селектор заголовка або посилання)
 */
const SOURCES = {
    poems: [
        {
            type: 'rss',
            name: 'UABook',
            url: 'https://uabook.com.ua/category/virsh/feed/',
        },
        {
            type: 'html',
            name: 'Poems.com.ua',
            url: 'https://poems.com.ua/section/klasychna-poeziia/',
            pageUrl: 'https://poems.com.ua/section/klasychna-poeziia/page/{page}/',
            maxPages: 15,
            selector: '.category_work_link .category_work_title',
        },
        {
            type: 'html',
            name: 'Poems.com.ua',
            url: 'https://poems.com.ua/section/suchasna-poeziia/',
            pageUrl: 'https://poems.com.ua/section/suchasna-poeziia/page/{page}/',
            maxPages: 15,
            selector: '.category_work_link .category_work_title',
        },
    ],
    essays: [
        {
            type: 'rss',
            name: 'Коридор',
            url: 'https://korydor.in.ua/ua/feed/',
        },
        {
            type: 'rss',
            name: 'Kontur Media',
            url: 'https://kontur.media/feed/',
        },
        {
            type: 'rss',
            name: 'Postimpreza',
            url: 'https://postimpreza.org/texts/feed/',
        },
        {
            type: 'rss',
            name: 'Сенсор',
            url: 'https://sensormedia.com.ua/category/essays/feed/',
        },
        {
            type: 'html',
            name: 'Спільне',
            url: 'https://commons.com.ua/uk/articles/',
            pageUrl: 'https://commons.com.ua/uk/articles/page/{page}/',
            maxPages: 15,
            selector: '.articles-list .article-title a',
        },
    ],
    stories: [
        {
            type: 'rss',
            name: 'UABook',
            url: 'https://uabook.com.ua/category/novela/feed/',
        },
        {
            type: 'rss',
            name: 'Зоряна Фортеця',
            url: 'https://short.starfort.in.ua/category/scenario/feed/',
        },
        {
            type: 'html',
            name: 'Poems.com.ua',
            url: 'https://poems.com.ua/section/proza/',
            pageUrl: 'https://poems.com.ua/section/proza/page/{page}/',
            maxPages: 15,
            selector: '.category_work_link .category_work_title',
        },
    ],
};

/**
 * екземпляр RSS-парсера
 */
const rssParser = new Parser({
    timeout: 15000,
    headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
        'Accept-Language': 'uk-UA,uk;q=0.9',
    },
});

/**
 * зчитує поточний файл data/library.json
 */
async function loadLibrary() {
    try {
        const rawData = await readFile(LIBRARY_PATH, 'utf-8');
        return JSON.parse(rawData);
    } catch (error) {
        // якщо файлу немає
        if (error.code === 'ENOENT') {
            return { poems: [], essays: [], stories: [] };
        }
        throw error;
    }
}

/**
 * зберігає оновлений об'єкт бібліотеки у файл data/library.json
 */
async function saveLibrary(library) {
    const jsonString = JSON.stringify(library, null, 2);
    await writeFile(LIBRARY_PATH, jsonString + '\n', 'utf-8');
}

/**
 * прибирає зайві пробіли та переноси рядків усередині заголовка
 */
function cleanText(text) {
    return text.replace(/\s+/g, ' ').trim();
}

/**
 * ставить асинхронну паузу на вказану кількість мілісекунд
 */
function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * перевіряє, чи текст написаний українською
 */
function isUkrainianText(text) {
    // /i ігнорує регістр
    const hasUkrainianLetters = /[іїєґ]/i.test(text);
    const hasRussianLetters = /[ыъэё]/i.test(text);

    return hasUkrainianLetters && !hasRussianLetters;
}

/**
 * завантажує та розбирає одну RSS-стрічку, приводячи кожен запис до нашого контракту даних
 */
async function fetchRssItems(source) {
    const feed = await rssParser.parseURL(source.url);

    return feed.items
        // відсіюємо биті записи, у яких немає посилання або заголовка
        .filter((item) => item.link && item.title)
        // перетворюємо "сирий" RSS-об'єкт на чистий формат
        .map((item) => ({
            title: cleanText(item.title),
            url: item.link.trim(),
            source: source.name,
        }));
}

/**
 * завантажує одну HTML-сторінку і витягує тексти за CSS-селектором
 */
async function fetchHtmlPage(url, source, page = 1) {
    const response = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(15000),
    });

    // 404 - нормальний сигнал кінця пагінації лише після 1-ї сторінки
    if (response.status === 404 && page > 1) {
        return null;
    }

    if (!response.ok) {
        throw new Error(`HTTP статус ${response.status}`);
    }

    const html = await response.text();
    const $ = cheerio.load(html);
    const items = [];

    $(source.selector).each((_, element) => {
        const $el = $(element);
        const title = cleanText($el.text());

        const rawHref =
            $el.closest('a').attr('href') ||
            $el.find('a').first().attr('href');

        if (!title || !rawHref) return;

        if (source.onlyUkrainian) {
            const descr = source.descrSelector
                ? cleanText($el.parent().find(source.descrSelector).text())
                : '';

            if (!isUkrainianText(`${title} ${descr}`)) return;
        }

        let absoluteUrl;
        try {
            absoluteUrl = new URL(rawHref, url).href;
        } catch {
            return;
        }

        items.push({
            title,
            url: absoluteUrl,
            source: source.name,
        });
    });

    return items;
}

/**
 * обходить від 1 до source.maxPages сторінок HTML-джерела з паузою між запитами
 */
async function fetchHtmlItems(source) {
    const maxPages = source.pageUrl ? (source.maxPages || 1) : 1;
    const allItems = [];

    for (let page = 1; page <= maxPages; page++) {
        const pageUrl =
            page === 1
                ? source.url
                : source.pageUrl.replace('{page}', page);

        if (page > 1) {
            // пауза 1 секунда між сторінками, щоб не перевантажувати сервер
            await delay(1000);
        }

        const pageItems = await fetchHtmlPage(pageUrl, source, page);

        // 404 або порожня сторінка - тексти закінчилися
        if (!pageItems || pageItems.length === 0) {
            break;
        }

        allItems.push(...pageItems);
    }

    return allItems;
}

/**
 * обирає потрібний парсер залежно від типу джерела (rss або html)
 */
async function fetchItems(source) {
    if (source.type === 'rss') {
        return fetchRssItems(source);
    }
    if (source.type === 'html') {
        return fetchHtmlItems(source);
    }
    throw new Error(`Невідомий тип джерела: ${source.type}`);
}

/**
 * читає стару базу, обходить усі джерела, відфільтровує дублікати й записує результат
 */
async function updateLibrary() {
    const library = await loadLibrary();
    let totalAdded = 0;

    // проходимо по кожній категорії
    for (const [category, sources] of Object.entries(SOURCES)) {
        // гарантуємо, що масив категорії існує в library
        if (!Array.isArray(library[category])) {
            library[category] = [];
        }

        // збираємо всі вже наявні URL у Set для перевірки дублікатів
        const existingUrls = new Set(library[category].map((item) => item.url));

        for (const source of sources) {
            try {
                console.log(`Завантажую [${category}] (${source.type.toUpperCase()}) з "${source.name}"...`);
                const items = await fetchItems(source);

                let addedFromSource = 0;

                for (const item of items) {
                    if (!existingUrls.has(item.url)) {
                        library[category].push(item);
                        existingUrls.add(item.url);
                        addedFromSource++;
                        totalAdded++;
                    }
                }

                console.log(`Знайдено: ${items.length}, додано нових: ${addedFromSource}`);
            } catch (error) {
                // якщо один сайт недоступний або змінив верстку - логуємо помилку й ідемо далі
                console.error(`Помилка для "${source.name}" (${source.url}): ${error.message}`);
            }
        }
    }

    await saveLibrary(library);
    console.log(`\nГотово! Усього додано нових текстів: ${totalAdded}`);
}

// запускаємо оновлення
updateLibrary();