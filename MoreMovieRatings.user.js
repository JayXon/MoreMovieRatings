// ==UserScript==
// @name         MoreMovieRatings
// @namespace    http://www.jayxon.com/
// @version      0.7.6
// @description  Show IMDb ratings on Douban, and vice versa
// @description:zh-CN 豆瓣和IMDb互相显示评分
// @author       JayXon
// @match        *://movie.douban.com/subject/*
// @match        *://www.douban.com/personage/*
// @match        *://www.imdb.com/title/tt*
// @match        *://letterboxd.com/film/*
// @grant        GM.xmlHttpRequest
// @connect      api.douban.com
// @connect      m.douban.com
// @connect      movie.douban.com
// @connect      p.media-imdb.com
// @connect      www.imdb.com
// @connect      www.omdbapi.com
// ==/UserScript==

'use strict';

function getURL_GM(url, headers, data, timeout) {
    return new Promise(resolve => {
        const opts = {
            method: data ? 'POST' : 'GET',
            url: url,
            headers: headers,
            data: data,
            onload: function (response) {
                if (response.status >= 200 && response.status < 400) {
                    resolve(response.responseText);
                } else {
                    console.error(`Error getting ${url}:`, response.status, response.statusText, response.responseText);
                    resolve();
                }
            },
            onerror: function (response) {
                console.error(`Error during GM.xmlHttpRequest to ${url}:`, response.statusText);
                resolve();
            },
            ontimeout: function () {
                console.error(`Timeout getting ${url}`);
                resolve();
            }
        };
        if (timeout) {
            opts.timeout = timeout;
        }
        GM.xmlHttpRequest(opts);
    });
}

async function getJSON_GM(url, headers, post_data) {
    const data = await getURL_GM(url, headers, post_data);
    if (data) {
        try {
            return JSON.parse(data);
        } catch (e) {
            console.error(`Error parsing JSON from ${url}:`, e);
        }
    }
}

async function getJSONP_GM(url, headers, post_data) {
    const data = await getURL_GM(url, headers, post_data);
    if (data) {
        try {
            const end = data.lastIndexOf(')');
            const [, json] = data.substring(0, end).split('(', 2);
            return JSON.parse(json);
        } catch (e) {
            console.error(`Error parsing JSONP from ${url}:`, e);
        }
    }
}

async function getJSON(url) {
    try {
        const response = await fetch(url);
        if (response.status >= 200 && response.status < 400)
            return await response.json();
        console.error(`Error fetching ${url}:`, response.status, response.statusText, await response.text());
    }
    catch (e) {
        console.error(`Error fetching ${url}:`, e);
    }
}

async function getIMDbHistogram(id) {
    const html = await getURL_GM(`https://www.imdb.com/title/${id}/ratings/`, undefined, undefined, 4000);
    if (!html)
        return;
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match)
        return;
    try {
        const next_data = JSON.parse(match[1]);
        const page_props = next_data?.props?.pageProps;
        let values =
            page_props?.contentData?.histogramData?.histogramValues ||
            page_props?.mainColumnData?.ratingsSummary?.histogram?.histogramValues;
        if (!Array.isArray(values)) {
            const hist_match = match[1].match(/"histogramValues":(\[[^\]]+\])/);
            if (hist_match)
                values = JSON.parse(hist_match[1]);
        }
        if (Array.isArray(values) && values.length === 10) {
            const histogram = {};
            for (const item of values) {
                if (item && item.rating >= 1 && item.rating <= 10 && typeof item.voteCount === 'number') {
                    histogram[item.rating] = item.voteCount;
                }
            }
            if (Object.keys(histogram).length === 10)
                return histogram;
        }
    } catch (e) {
        console.error('Error parsing IMDb histogram:', e);
    }
}

async function getIMDbInfo(id) {
    const keys = ['40700ff1', '4ee790e0', 'd82cb888', '386234f9', 'd58193b6', '15c0aa3f'];
    const apikey = keys[Math.floor(Math.random() * keys.length)];
    const omdbapi_url = `https://www.omdbapi.com/?tomatoes=true&apikey=${apikey}&i=${id}`;
    const imdb_url = `https://p.media-imdb.com/static-content/documents/v1/title/${id}/ratings%3Fjsonp=imdb.rating.run:imdb.api.title.ratings/data.json`;
    let [omdb_data, imdb_data] = await Promise.all([getJSON(omdbapi_url), getJSONP_GM(imdb_url)]);
    omdb_data = omdb_data || {};
    if (imdb_data?.resource) {
        const resource = imdb_data.resource;
        if (resource.rating) {
            omdb_data.imdbRating = resource.rating;
        }
        if (resource.ratingCount) {
            omdb_data.imdbVotes = resource.ratingCount;
        }
        if (resource.ratingsHistograms?.["IMDb Users"]) {
            omdb_data.histogram = resource.ratingsHistograms["IMDb Users"].histogram;
        }
        if (resource.topRank) {
            omdb_data.topRank = resource.topRank;
        }
    }
    return omdb_data;
}

async function getDoubanAPI(query) {
    return await getJSON_GM(`https://api.douban.com/v2/${query}`, {
        "Content-Type": "application/x-www-form-urlencoded; charset=utf8",
    }, "apikey=0ab215a8b1977939201640fa14c66bab");
}

async function getDoubanHistogram(douban_id) {
    const data = await getJSON_GM(
        `https://m.douban.com/rexxar/api/v2/movie/${douban_id}/rating`,
        { Referer: `https://m.douban.com/movie/subject/${douban_id}/` }
    );
    if (data && Array.isArray(data.stats) && data.stats.length === 5 && data.stats.some(v => v > 0)) {
        return data.stats;
    }
}

function doubanStatsToHistogram(stats, num_raters) {
    if (!Array.isArray(stats) || stats.length !== 5 || !stats.some(v => v > 0))
        return;
    const total = isEmpty(num_raters) ? 0 : Number(num_raters.toString().replace(/,/g, ''));
    const histogram = {};
    for (let i = 0; i < 5; i++) {
        histogram[i + 1] = total > 0 ? Math.round(stats[i] * total) : stats[i];
    }
    return histogram;
}

async function getDoubanInfo(id) {
    const data = await getDoubanAPI(`movie/imdb/${id}`);
    if (data) {
        if (isEmpty(data.alt))
            return;
        const url = data.alt.replace('/movie/', '/subject/') + '/';
        const douban_id = url.match(/\/subject\/(\d+)/)?.[1];
        const alt_title = data.alt_title?.includes(' / ') ? data.alt_title.split(' / ')[0].trim() : '';
        return {
            id: douban_id,
            url,
            rating: data.rating,
            title: alt_title || data.title,
            needs_subject_title: isEmpty(data.alt_title),
        };
    }
    // Fallback to search.
    const search = await getJSON_GM(`https://movie.douban.com/j/subject_suggest?q=${id}`);
    if (search?.[0]?.id) {
        const douban_id = search[0].id;
        const abstract = await getJSON_GM(`https://movie.douban.com/j/subject_abstract?subject_id=${douban_id}`);
        const average = abstract?.subject?.rate || '?';
        return {
            id: douban_id,
            url: `https://movie.douban.com/subject/${douban_id}/`,
            rating: { numRaters: '', max: 10, average },
            title: search[0].title,
        };
    }
}

function isEmpty(s) {
    return !s || s === 'N/A';
}

function formatNumber(n) {
    if (n === null || n === undefined)
        return '';
    const s = n.toString().trim();
    if (!s)
        return '';
    const num = Number(s.replace(/,/g, ''));
    return Number.isNaN(num) ? s : new Intl.NumberFormat('en-US').format(num);
}

function insertDoubanHistogram(rating_self, histogram) {
    if (!rating_self || !histogram || rating_self.nextElementSibling?.classList.contains('ratings-on-weight'))
        return;
    const keys = Object.keys(histogram).map(Number).sort((a, b) => b - a);
    const max = Math.max(...Object.values(histogram));
    const total = Object.values(histogram).reduce((a, b) => a + b, 0);
    if (max <= 0 || total <= 0)
        return;
    const is_five_star = keys.length === 5;
    let histogram_html = '<div class="ratings-on-weight">';
    for (const i of keys) {
        const percent = histogram[i] * 100 / total;
        const label = is_five_star ? `${i}星` : `${i}`;
        const label_style = is_five_star ? '' : ' style="width:18px;text-align:center"';
        histogram_html += `<div class="item">
            <span class="stars${i} starstop"${label_style}>${label}</span>
            <div class="power" style="width:${64 / max * histogram[i]}px"></div>
            <span class="rating_per">${percent.toFixed(1)}%</span>
            <br>
        </div>`;
    }
    histogram_html += '</div>';
    rating_self.insertAdjacentHTML('afterend', histogram_html);
}

function insertDoubanRatingDiv(parent, title, rating, link, num_raters, histogram) {
    let star = (5 * Math.round(rating)).toString();
    if (star.length == 1)
        star = '0' + star;
    if (typeof rating === 'number')
        rating = rating.toFixed(1);
    parent.insertAdjacentHTML('beforeend',
        `<div class="rating_logo">${title}</div>
        <div class="rating_self clearfix">
            <strong class="ll rating_num">${rating}</strong>
            <div class="rating_right">
                <div class="ll bigstar${star}"></div>
                <div style="clear: both" class="rating_sum"><a href=${link} target=_blank>${formatNumber(num_raters)}人评价</a></div>
            </div>
        </div>`);
    const rating_selfs = parent.querySelectorAll('.rating_self');
    const rating_self = rating_selfs[rating_selfs.length - 1];
    insertDoubanHistogram(rating_self, histogram);
    return rating_self;
}

const TOMATO_ICONS = {
    fresh: '<svg class="mmr-rt-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6.5c-5 0-8.6 3.1-8.6 7.3 0 4.3 3.5 7.7 8.6 7.7s8.6-3.4 8.6-7.7c0-4.2-3.6-7.3-8.6-7.3z" fill="#fa320a"/><ellipse cx="8.4" cy="11.4" rx="1.6" ry="2.5" transform="rotate(-22 8.4 11.4)" fill="#ff7d5c" opacity="0.65"/><path d="M12 7.2c-1.8 0-3.5.7-4.8 1.9.7-1.6 1.8-2.6 3.4-3.1-1.3-.5-2.7-.5-4 .1 1.3-1.2 3.1-1.7 4.9-1.1l.5-2.2c.1-.4.6-.6 1-.4.4.1.6.6.4 1l-.6 1.8c1.7-.7 3.5-.3 4.8.9-1.3-.6-2.7-.6-4-.1 1.6.5 2.7 1.5 3.4 3.1-1.3-1.2-3-1.9-5-1.9z" fill="#3da62c"/></svg>',
    rotten: '<svg class="mmr-rt-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12.5 3.2c1.1 0 1.7 1.3 1.5 2.7-.2 1.2.6 1.7 1.6 1.1 1.3-.8 2.9-1.3 3.7-.3.8.9.1 2.5-1.2 3.5-1 .8-.8 1.7.4 2.1 1.6.5 2.8 1.5 2.5 2.7-.3 1.2-1.8 1.5-3.4 1.1-1.1-.3-1.8.3-1.5 1.5.4 1.6.1 3.1-1.1 3.4-1.2.3-2.3-.9-3-2.4-.5-1.1-1.5-1.1-2.1 0-.9 1.5-2.1 2.5-3.2 1.9-1.1-.6-.9-2.2-.2-3.6.5-1 .1-1.8-1-1.9-1.6-.1-2.9-.9-2.8-2.2.1-1.2 1.6-1.9 3.2-1.8 1.2.1 1.7-.7 1-1.8-.9-1.3-1.2-2.8-.1-3.5 1.1-.7 2.5.2 3.5 1.4.8.9 1.7.7 1.9-.6.2-1.4.8-2.3 1.3-2.3z" fill="#5aa829"/><circle cx="10.2" cy="11.8" r="2.2" fill="#468b1e" opacity="0.45"/><circle cx="14.2" cy="13.2" r="1.4" fill="#468b1e" opacity="0.45"/></svg>',
    full: '<svg class="mmr-rt-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="8.5" cy="7.5" r="2.6" fill="#ffd54f"/><circle cx="12" cy="6.2" r="2.9" fill="#ffca28"/><circle cx="15.5" cy="7.6" r="2.5" fill="#ffd54f"/><circle cx="10.2" cy="9.2" r="2.2" fill="#ffe082"/><circle cx="14" cy="9.2" r="2.2" fill="#ffe082"/><path d="M5.5 9.8h13l-1.7 11.2H7.2L5.5 9.8z" fill="#e53935"/><path d="M8.7 9.8h2.2l-.5 11.2H8.9L8.7 9.8zm4.4 0h2.2l-.2 11.2h-1.5l-.5-11.2z" fill="#fff"/><rect x="4.8" y="9" width="14.4" height="1.8" rx="0.8" fill="#c62828"/></svg>',
    spilled: '<svg class="mmr-rt-icon" viewBox="0 0 24 24" aria-hidden="true"><g transform="translate(-1.5 -1.5) rotate(125 12 12)"><path d="M7.5 6.5h9l-1.2 9.5H8.7L7.5 6.5z" fill="#e53935"/><path d="M10.1 6.5h1.6l-.3 9.5h-1.1l-.2-9.5zm2.9 0h1.6l-.2 9.5h-1.1l-.3-9.5z" fill="#fff"/><rect x="6.9" y="5.8" width="10.2" height="1.5" rx="0.6" fill="#c62828"/></g><circle cx="17.2" cy="16.8" r="1.8" fill="#8bc34a"/><circle cx="19.8" cy="18.5" r="1.5" fill="#7cb342"/><circle cx="15.2" cy="19.6" r="1.5" fill="#9ccc65"/></svg>',
};

function ensureDoubanExtraRatingStyles() {
    if (document.getElementById('mmr-douban-extra-style'))
        return;
    const style = document.createElement('style');
    style.id = 'mmr-douban-extra-style';
    style.textContent = `
        #interest_sectl .mmr-extra-ratings {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            box-sizing: border-box;
        }
        #interest_sectl .mmr-extra-ratings--separated {
            margin-top: 10px;
            padding-top: 10px;
            border-top: 1px solid #eaeaea;
        }
        #interest_sectl .mmr-score-card,
        #interest_sectl a.mmr-score-card:link,
        #interest_sectl a.mmr-score-card:visited {
            flex: 1 1 0;
            min-width: 0;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 3px;
            padding: 5px 2px 6px;
            background: #fafafa;
            border: 1px solid #ececec;
            border-radius: 6px;
            text-decoration: none;
            color: #494949;
            box-sizing: border-box;
            transition: background-color 0.15s ease, border-color 0.15s ease;
        }
        #interest_sectl a.mmr-score-card:hover,
        #interest_sectl a.mmr-score-card:active {
            background: #f1f1f1;
            border-color: #dcdcdc;
            color: #111;
            text-decoration: none;
        }
        #interest_sectl .mmr-score-card--wide {
            flex: 1 0 100%;
            padding: 5px 8px 6px;
        }
        #interest_sectl .mmr-score-card--row,
        #interest_sectl .mmr-score-card:only-child:not(.mmr-score-card--wide) {
            flex: 1 0 100%;
            flex-direction: row;
            justify-content: space-between;
            padding: 5px 8px;
        }
        #interest_sectl .mmr-score-label {
            font-size: 11px;
            line-height: 1.2;
            color: #9b9b9b;
            white-space: nowrap;
        }
        #interest_sectl .mmr-score-value {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 3px;
            height: 24px;
            line-height: 1;
        }
        #interest_sectl .mmr-rt-scores {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            height: 24px;
            line-height: 1;
        }
        #interest_sectl .mmr-rt-item {
            display: inline-flex;
            align-items: center;
            gap: 3px;
        }
        #interest_sectl .mmr-rt-icon {
            width: 22px;
            height: 22px;
            flex-shrink: 0;
            display: block;
        }
        #interest_sectl .mmr-rt-num {
            font-size: 15px;
            font-weight: 700;
            color: #494949;
            font-variant-numeric: tabular-nums;
            letter-spacing: -0.2px;
            white-space: nowrap;
        }
        #interest_sectl .mmr-meta-badge {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 28px;
            height: 24px;
            padding: 0 6px;
            border-radius: 4px;
            font-size: 14px;
            font-weight: 700;
            line-height: 1;
            font-variant-numeric: tabular-nums;
            box-sizing: border-box;
        }
    `;
    document.head.appendChild(style);
}

function createDoubanScoreCard(url, tooltip, label_text, extra_class) {
    const card = document.createElement(url ? 'a' : 'div');
    card.className = extra_class ? `mmr-score-card ${extra_class}` : 'mmr-score-card';
    if (url) {
        card.href = url;
        card.target = '_blank';
        card.rel = 'noopener noreferrer';
    }
    if (tooltip) {
        card.title = tooltip;
    }
    const label = document.createElement('span');
    label.className = 'mmr-score-label';
    label.textContent = label_text;
    card.appendChild(label);
    return card;
}

function insertDoubanExtraRatings(parent, id, data, tomato_score, has_imdb) {
    const metascore_num = isEmpty(data.Metascore) ? NaN : parseInt(data.Metascore, 10);
    const has_metascore = !Number.isNaN(metascore_num);
    const tomato_num = isEmpty(tomato_score) ? NaN : parseInt(tomato_score, 10);
    const has_tomato = !Number.isNaN(tomato_num);
    if (!has_tomato && !has_metascore)
        return;

    ensureDoubanExtraRatingStyles();
    const container = document.createElement('div');
    container.className = has_imdb ? 'mmr-extra-ratings mmr-extra-ratings--separated' : 'mmr-extra-ratings';

    const user_meter_num = isEmpty(data.tomatoUserMeter) ? NaN : parseInt(data.tomatoUserMeter, 10);
    const has_audience = has_tomato && !Number.isNaN(user_meter_num);

    // Rotten Tomatoes
    if (has_tomato) {
        const is_fresh = tomato_num >= 60;
        let tomato_url = '';
        if (!isEmpty(data.tomatoURL) && /^https?:\/\//i.test(data.tomatoURL)) {
            tomato_url = data.tomatoURL.replace(/^http:\/\//i, 'https://');
        } else if (!isEmpty(data.Title)) {
            tomato_url = `https://www.rottentomatoes.com/search?search=${encodeURIComponent(data.Title)}`;
        }
        let tooltip = `Rotten Tomatoes: ${tomato_score} (${is_fresh ? 'Fresh' : 'Rotten'})`;
        if (has_audience) {
            tooltip += ` · Audience: ${user_meter_num}%`;
        }
        const card = createDoubanScoreCard(
            tomato_url,
            tooltip,
            '烂番茄',
            has_audience ? 'mmr-score-card--wide' : ''
        );

        const value_wrap = document.createElement('span');
        value_wrap.className = has_audience ? 'mmr-rt-scores' : 'mmr-score-value';

        const addTomatoItem = (target, icon_key, text) => {
            const item = document.createElement('span');
            item.className = 'mmr-rt-item';
            item.insertAdjacentHTML('beforeend', TOMATO_ICONS[icon_key]);
            const num = document.createElement('span');
            num.className = 'mmr-rt-num';
            num.textContent = text;
            item.appendChild(num);
            target.appendChild(item);
        };

        if (has_audience) {
            addTomatoItem(value_wrap, is_fresh ? 'fresh' : 'rotten', tomato_score);
            const user_rating = parseFloat(data.tomatoUserRating);
            const is_liked = !Number.isNaN(user_rating) ? user_rating >= 3.5 : user_meter_num >= 60;
            addTomatoItem(value_wrap, is_liked ? 'full' : 'spilled', `${user_meter_num}%`);
        } else {
            value_wrap.insertAdjacentHTML('beforeend', TOMATO_ICONS[is_fresh ? 'fresh' : 'rotten']);
            const num = document.createElement('span');
            num.className = 'mmr-rt-num';
            num.textContent = tomato_score;
            value_wrap.appendChild(num);
        }

        card.appendChild(value_wrap);
        container.appendChild(card);
    }

    // Metascore
    if (has_metascore) {
        let meta_bg;
        let meta_fg = '#fff';
        let meta_desc;
        if (metascore_num >= 61) {
            meta_bg = '#54b32a';
            meta_desc = metascore_num >= 81 ? 'Universal Acclaim' : 'Generally Favorable';
        } else if (metascore_num >= 40) {
            meta_bg = '#ffcc33';
            meta_fg = '#262626';
            meta_desc = 'Mixed or Average';
        } else {
            meta_bg = '#e53935';
            meta_desc = metascore_num >= 20 ? 'Generally Unfavorable' : 'Overwhelming Dislike';
        }
        const card = createDoubanScoreCard(
            `https://www.imdb.com/title/${id}/criticreviews`,
            `Metascore: ${metascore_num}/100 (${meta_desc})`,
            'Metascore',
            has_audience ? 'mmr-score-card--row' : ''
        );
        const value_wrap = document.createElement('span');
        value_wrap.className = 'mmr-score-value';
        const badge = document.createElement('span');
        badge.className = 'mmr-meta-badge';
        badge.style.backgroundColor = meta_bg;
        badge.style.color = meta_fg;
        badge.textContent = String(metascore_num);
        value_wrap.appendChild(badge);
        card.appendChild(value_wrap);
        container.appendChild(card);
    }

    parent.appendChild(container);
}

function insertDoubanInfo(name, value) {
    const info = document.querySelector('#info');
    if (info) {
        if (info.lastElementChild.nodeName != 'BR')
            info.insertAdjacentHTML('beforeend', '<br>');
        info.insertAdjacentHTML('beforeend', `<span class="pl">${name}:</span> ${value}<br>`);
    }
}

function attachLetterboxdTooltips(container) {
    let tip = null;
    const hide = () => {
        if (tip) {
            tip.remove();
            tip = null;
        }
    };
    container.querySelectorAll('.tooltip').forEach(el => {
        el.removeAttribute('title');
        el.addEventListener('mouseenter', () => {
            hide();
            const text = el.dataset.originalTitle;
            if (!text)
                return;
            tip = document.createElement('div');
            tip.className = 'twipsy fade above in';
            tip.style.top = '0';
            tip.style.left = '0';
            tip.style.display = 'block';
            tip.style.pointerEvents = 'none';
            const arrow = document.createElement('div');
            arrow.className = 'twipsy-arrow';
            const inner = document.createElement('div');
            inner.className = 'twipsy-inner';
            inner.textContent = text;
            tip.append(arrow, inner);
            document.body.appendChild(tip);
            if (getComputedStyle(tip).position !== 'absolute') {
                hide();
                el.title = text;
                return;
            }
            const rect = el.getBoundingClientRect();
            tip.style.top = `${rect.top + window.scrollY - tip.offsetHeight}px`;
            tip.style.left = `${rect.left + window.scrollX + rect.width / 2 - tip.offsetWidth / 2}px`;
        });
        el.addEventListener('mouseleave', hide);
        el.addEventListener('blur', hide);
    });
}

function updateLetterboxdHistogram(rating_el, link, num_raters, histogram) {
    if (!rating_el || !histogram)
        return false;
    const columns = [...rating_el.querySelectorAll('tr.column')];
    const keys = Object.keys(histogram).map(Number).sort((a, b) => a - b);
    const max = Math.max(...Object.values(histogram));
    const total = Object.values(histogram).reduce((a, b) => a + b, 0);
    if (columns.length !== 10 || max <= 0 || total <= 0 || (keys.length !== 10 && keys.length !== 5))
        return false;
    let target_columns = columns;
    if (keys.length === 5) {
        for (let idx = 0; idx < 10; idx += 2) {
            columns[idx].remove();
        }
        target_columns = columns.filter((_, idx) => idx % 2 === 1);
    }
    const has_counts = !isEmpty(num_raters);
    for (let idx = 0; idx < keys.length; idx++) {
        const current = histogram[keys[idx]] || 0;
        const percent = current * 100 / total;
        const column = target_columns[idx];
        column.style.setProperty('--value', current / max);
        const bar = column.querySelector('a.barcolumn');
        if (bar) {
            bar.href = link;
            bar.target = '_blank';
            const orig_title = bar.dataset.originalTitle || bar.title || '';
            let new_title = has_counts
                ? orig_title.replace(/^(?:No|[\d,]+)/, formatNumber(current))
                : orig_title.replace(/^(?:No|[\d,]+)\s+/, '');
            if (/\d+%/.test(new_title)) {
                new_title = new_title.replace(/\d+%/, `${Math.round(percent)}%`);
            } else if (new_title) {
                new_title += ` (${Math.round(percent)}%)`;
            }
            bar.dataset.originalTitle = new_title;
        }
    }
    rating_el.querySelectorAll('.chart, .stars.-start').forEach(el => {
        el.style.visibility = '';
        el.style.pointerEvents = '';
    });
    return true;
}

function insertLetterboxdRating(ratings, title, title_href, rating, link, num_raters, histogram) {
    let new_rating = ratings.cloneNode(true);
    new_rating.querySelector('a[href$="/fans/"]')?.remove();
    const title_element = new_rating.querySelector('a[href$="/ratings/"]');
    title_element.textContent = title;
    title_element.href = title_href;
    title_element.target = '_blank';
    let average_element = new_rating.querySelector('a.averagerating');
    if (!average_element) {
        average_element = document.createElement('a');
        average_element.classList.add('averagerating', 'tooltip');
        const layout = new_rating.querySelector('.rating-histogram .layout') || new_rating.querySelector('.rating-histogram');
        if (layout) {
            layout.append(average_element);
        }
    }
    const average_rating = rating / 2;
    average_element.textContent = average_rating.toFixed(1);
    average_element.href = link;
    average_element.target = '_blank';
    const formatted_raters = formatNumber(num_raters);
    const tooltip = formatted_raters
        ? `Weighted average of ${average_rating.toFixed(2)} based on ${formatted_raters} ratings`
        : `Weighted average of ${average_rating.toFixed(2)}`;
    average_element.dataset.originalTitle = tooltip;
    if (!updateLetterboxdHistogram(new_rating, link, num_raters, histogram)) {
        new_rating.querySelectorAll('.chart, .stars.-start').forEach(el => {
            el.style.visibility = 'hidden';
            el.style.pointerEvents = 'none';
        });
    }
    attachLetterboxdTooltips(new_rating);
    ratings.after(new_rating);
    return new_rating;
}

function linkifyIMDbNode(text_node, url_base) {
    const id = text_node.textContent.trim();
    let a = document.createElement('a');
    a.href = url_base + id;
    a.target = '_blank';
    a.appendChild(document.createTextNode(id));
    text_node.replaceWith(a);
    a.insertAdjacentText('beforebegin', ' ');
    return id;
}

(async () => {
    let host = location.hostname;
    if (host === 'movie.douban.com') {
        let sectl = document.getElementById('interest_sectl');
        if (!sectl) {
            // No rating, might be censored, try to recover using API
            const douban_id = location.href.match(/douban\.com\/subject\/(\d+)/)[1];
            if (!douban_id)
                return;

            // Insert related div back in
            const subjectwrap = document.querySelector('.subjectwrap');
            const subject = document.querySelector('.subject');
            if (!subjectwrap || !subject)
                return;
            sectl = document.createElement('div');
            sectl.id = 'interest_sectl';
            subjectwrap.insertBefore(sectl, subject.nextSibling);
            const rating_wrap = document.createElement('div');
            rating_wrap.className = 'rating_wrap';
            sectl.appendChild(rating_wrap);

            const douban_histogram_promise = getDoubanHistogram(douban_id);
            const data = await getDoubanAPI(`movie/${douban_id}`);

            if (data && data.rating && !isEmpty(data.rating.average)) {
                const rating_self = insertDoubanRatingDiv(rating_wrap, '豆瓣评分', data.rating.average, `https://movie.douban.com/subject/${douban_id}/collections`, data.rating.numRaters);
                rating_wrap.title = '此条目的豆瓣评分已被和谐，MoreMovieRatings恢复了部分评分';
                douban_histogram_promise.then(stats => {
                    insertDoubanHistogram(rating_self, doubanStatsToHistogram(stats, data.rating.numRaters));
                });
            }
            // Move it down to leave space for fixed rating.
            if (document.querySelector('#movie-rating-iframe'))
                sectl.style.marginTop = '96px';
        } else {
            sectl.querySelectorAll('span[property="v:votes"]').forEach(votes => {
                votes.textContent = formatNumber(votes.textContent);
            });
        }

        // Douban stops linking to IMDb, so find the text node instead and retore the link.
        const imdb_text = [...document.querySelectorAll('#info > span.pl')].find(s => s.innerText.trim() == 'IMDb:');
        if (!imdb_text) {
            console.log('IMDb id not available');
            return;
        }
        const text_node = imdb_text.nextSibling;
        const id = linkifyIMDbNode(text_node, 'https://www.imdb.com/title/');

        const imdb_histogram_promise = getIMDbHistogram(id);
        const data = await getIMDbInfo(id);
        if (!data)
            return;
        const tomato_score = data.Ratings?.find(r => r.Source === 'Rotten Tomatoes')?.Value || null;
        const has_imdb = !isEmpty(data.imdbRating);
        const has_metascore = !isEmpty(data.Metascore) && !Number.isNaN(parseInt(data.Metascore, 10));
        const has_tomato = !isEmpty(tomato_score) && !Number.isNaN(parseInt(tomato_score, 10));
        if (!has_imdb && !has_metascore && !has_tomato) {
            console.log('MoreMovieRatings: No ratings found');
            return;
        }
        const ratings = document.createElement('div');
        ratings.style.padding = '15px 0';
        ratings.style.borderTop = '1px solid #eaeaea';
        let rating_wrap = document.querySelector('.friends_rating_wrap');
        if (!rating_wrap)
            rating_wrap = document.querySelector('.rating_wrap');
        sectl.insertBefore(ratings, rating_wrap.nextSibling);
        ratings.className = 'rating_wrap clearbox';
        // Reduce whitespace
        sectl.style.marginBottom = document.querySelector('.colbutt') ? '-136px' : '-154px';
        const rec_sec = document.querySelector('.rec-sec');
        if (rec_sec)
            rec_sec.style.width = '488px';
        const interest_sect_level = document.querySelector('#interest_sect_level');
        if (interest_sect_level)
            interest_sect_level.style.width = '488px';
        // IMDb
        if (has_imdb) {
            const rating_self = insertDoubanRatingDiv(ratings, 'IMDb评分', data.imdbRating, `https://www.imdb.com/title/${id}/ratings`, data.imdbVotes, data.histogram);
            if (!data.histogram) {
                imdb_histogram_promise.then(histogram => insertDoubanHistogram(rating_self, histogram));
            }
            // IMDb Top 250
            if (!isEmpty(data.topRank) && data.topRank <= 250) {
                // inject css if needed
                if (document.getElementsByClassName('top250').length === 0) {
                    const style = document.createElement('style');
                    style.innerHTML = '.top250{background:url(https://img1.doubanio.com/f/movie/f8a7b5e23d00edee6b42c6424989ce6683aa2fff/pics/movie/top250_bg.png) no-repeat;width:150px;font:12px Helvetica,Arial,sans-serif;margin:5px 0;color:#744900}.top250 span{display:inline-block;text-align:center;height:18px;line-height:18px}.top250 a,.top250 a:link,.top250 a:hover,.top250 a:active,.top250 a:visited{color:#744900;text-decoration:none;background:none}.top250-no{width:34%}.top250-link{width:66%}';
                    document.head.appendChild(style);
                }
                let after = document.getElementById('dale_movie_subject_top_icon');
                if (!after)
                    after = document.querySelector('h1');
                after.insertAdjacentHTML('beforebegin', `<div class="top250"><span class="top250-no">No.${data.topRank}</span><span class="top250-link"><a href="https://www.imdb.com/chart/top">IMDb Top 250</a></span></div>`);
                [].forEach.call(document.getElementsByClassName('top250'), function (e) {
                    e.style.display = 'inline-block';
                });
            }
        }

        // Rotten Tomatoes & Metascore
        insertDoubanExtraRatings(ratings, id, data, tomato_score, has_imdb);

        // MPAA Rating
        if (!isEmpty(data.Rated)) {
            insertDoubanInfo('MPAA评级', data.Rated);
        }

        // Box office
        if (!isEmpty(data.BoxOffice)) {
            insertDoubanInfo('票房', data.BoxOffice);
        }
    } else if (host === 'www.douban.com') {
        // www.douban.com/personage/*
        let person_id_node = [...document.querySelectorAll('span.value')].find(s => s.innerText.trim().match(/^nm\d+/));
        if (person_id_node) {
            linkifyIMDbNode(person_id_node, 'https://www.imdb.com/name/');
        }
    } else if (host === 'www.imdb.com') {
        const id = location.href.match(/tt\d+/);
        if (!id)
            return;
        const data = await getDoubanInfo(id);
        if (!data)
            return;
        const imdb_rating = document.querySelector('.rating-bar__base-button');
        if (!imdb_rating) {
            console.log('rating bar not found, IMDb UI updated again?');
            return;
        }

        let douban_rating = imdb_rating.cloneNode(true);
        douban_rating.firstElementChild.textContent = 'Douban RATING';
        const douban_link = douban_rating.children[1];
        douban_link.href = data.url;
        douban_link.target = '_blank';
        douban_link.title = data.title;
        if (data.needs_subject_title && data.id) {
            getDoubanAPI(`movie/subject/${data.id}`).then(subject => {
                if (subject && !isEmpty(subject.title)) {
                    douban_link.title = subject.title;
                }
            });
        }
        const rating_div = douban_rating.querySelector('div[data-testid="hero-rating-bar__aggregate-rating__score"]');
        rating_div.firstElementChild.textContent = data.rating.average;
        rating_div.nextElementSibling.nextElementSibling.textContent = new Intl.NumberFormat("en-US", {
            notation: 'compact',
        }).format(data.rating.numRaters);
        imdb_rating.insertAdjacentElement('beforebegin', douban_rating);
    } else if (host === 'letterboxd.com') {
        const imdb_link = document.querySelector('.text-link a[href*="://www.imdb.com/"]');
        if (!imdb_link)
            return;
        const id = imdb_link.href.match(/tt\d+/)?.[0];
        if (!id)
            return;

        const imdb_histogram_promise = getIMDbHistogram(id);
        const [imdb_data, douban_data] = await Promise.all([getIMDbInfo(id), getDoubanInfo(id)]);
        const ratings = document.querySelector('.ratings-histogram-chart');
        if (!ratings) {
            console.log('ratings section not found');
            return;
        }

        if (imdb_data && !isEmpty(imdb_data.imdbRating)) {
            const imdb_ratings_url = `https://www.imdb.com/title/${id}/ratings`;
            const imdb_el = insertLetterboxdRating(ratings, 'IMDb', 'https://www.imdb.com/title/' + id, imdb_data.imdbRating, imdb_ratings_url, imdb_data.imdbVotes, imdb_data.histogram);
            if (!imdb_data.histogram) {
                imdb_histogram_promise.then(histogram => updateLetterboxdHistogram(imdb_el, imdb_ratings_url, imdb_data.imdbVotes, histogram));
            }
        }

        if (douban_data && !isEmpty(douban_data.rating.average) && douban_data.rating.average !== '?') {
            const douban_comments_url = douban_data.url + 'comments';
            const douban_el = insertLetterboxdRating(ratings, 'Douban', douban_data.url, douban_data.rating.average, douban_comments_url, douban_data.rating.numRaters);
            if (douban_data.id) {
                getDoubanHistogram(douban_data.id).then(stats => {
                    updateLetterboxdHistogram(douban_el, douban_comments_url, douban_data.rating.numRaters, doubanStatsToHistogram(stats, douban_data.rating.numRaters));
                });
            }
        }
    }
})();
