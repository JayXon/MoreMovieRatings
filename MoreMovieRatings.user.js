// ==UserScript==
// @name         MoreMovieRatings
// @namespace    http://www.jayxon.com/
// @version      0.7.5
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
        if (isEmpty(data.imdbRating) && isEmpty(data.Metascore)) {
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
        if (!isEmpty(data.imdbRating)) {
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

        // Metascore
        if (!isEmpty(data.Metascore)) {
            const metascore = parseInt(data.Metascore);
            let metacolor;
            if (metascore >= 60)
                metacolor = '#6c3';
            else if (metascore >= 40)
                metacolor = '#fc3';
            else
                metacolor = '#f00';
            ratings.insertAdjacentHTML('beforeend',
                `<br>Metascore:
                <span style="background-color: ${metacolor}; color: #fff; height: 24px; width: 24px; line-height: 24px; vertical-align: middle; display: inline-block; text-align: center; font-weight: bold">
                    ${data.Metascore}
                </span>`
            );
        }

        // Rotten Tomatoes
        let tomato_score = null;
        for (let i in data.Ratings) {
            if (data.Ratings[i].Source == 'Rotten Tomatoes') {
                tomato_score = data.Ratings[i].Value;
                break;
            }
        }
        if (tomato_score) {
            ratings.insertAdjacentHTML('beforeend', '<br>');

            const tomatoimg = {
                'certified': 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAEyElEQVR4AdWTY4DkSABGXyXpTqYxRk+PT2sLZ9u2bdu2bdvmeG27b8dWWkhSZxO/7sWo7xX53yP4C/yGGtx7M/f+20xWtivNE5mOBAGicp4zZ+4C53Pg3X8l0DVh3H+695GjDuLwxqjklsd8lBbaDN/Y+vZaP89FcaHDqDyn9dQbkxcBz/xtwaAC19CZz3jm1a4X+gfVOhcfH+G9SjejBqeonaMzYpDFgy96OHi3GMUBG78Oi2fw3lG3mwcAsT8VDP4m/FV97pd9GB/WGDS1KRQVSE4+IMxDs3OZEjTJVGwkMHJQikPPz+SW80z6TMGSma7lwNA/FBiaMFY+m9V307uanpUuOfmgKO9U6l+HR4lZKue9HKQs6HDqZm3oikN/WLAipHHZPX5KAjbnHh7htefFPcCZfI/Gzzh3d//NxaNj+hYtBg++4qG8THLkPjGqm7O5e3ohfQv6aGkQxNI34ooxK8nwwdANbIZtlGLUJjajh1sEjzHOGHXowE1A629a0Pt2Vuym9zRji/EpSgocKsocLvyigh7Nz4LVCTxzenAhMXYsYJdglHHlvWwV6MaMCl76OI0PanROODDCp2/LH1vxo2Byhb5Z9XPu2qNu9JHhl1xwdJgQmTxYE6AkIVmUpaFKgcsFAUUwfrrJ/CIXnjGCC8vX8dS7GmZEECxwGO6jFQj+QnDqlhlX335H8goFAaqksdbLxx/ks9faGHqGxsW7ZeCNSbRei/WjvJz2Qi+jVsWYm6XSMtTNTic30tCnMHyjFMl13h+zNX5cUEjHUnCkgHZB5u1+DvYluW+cQXxsBkWmxa5zTQY1WNwmFELFGsPXCEYOOIysj6MZfoacY2IlVaTb4TeDLEAIW0UCqToDxxaIPJWzvQauiAuJRqo4RSoe46DP+5kxwYcEpABUSHyShn52GGwBUe23gvqQtU5J6EgNFFNF1UDRBcKrIoJ+SElEdwzFLSiwYKMVMRQBErAERBQHY5WOXurQFib+G8H8hvgnyoCXL9bGsRokVliiNMdRZBy1O4qqqCTaTGhPIWLg9Fnca6cYprkwHQdHKuQuTRKIChbPEp/8RhBOOD33vas0dRZdUrzDhdvyxGMPc8TRx4G0KdtgI6ZOHE9HcwPX3HgTjz76KG9VVhOq+ozLH36IpfPn49EVojc4HHPErjQ3zO35jaB4WP7F9WPLi70rY8xpNJm9cAVjmsMYHi+azCXc20V1kyTUESPl7uHFV98jsMlwTDNBTTPsd9Il335vcATqpOBRwNE/CrICaUcUb2js3dJuo/TbrP3oCzq7ljKz3WL9nDcZ1OlQvtmevL8uwsKuJPH+TGa0xhk+qBB/YQXvrYvy8hM3EdjvEtpMSVZMEl7acefCytZLRGbAc9wxD41+tDeUojIkiX/cCgKMybnEpnei+DUc00IIkFIihIIQgmQq+e2zy+OGpETNMbC/mQRZBsVjM9huTx+rq8IIAN3jOmT/28c//1FlBDuRAkBLOM1OOBni7yBxlOy0LSxVQqZOsSLJlomFdU+v3kkD8Aa8g1r7QF3aRv/KvhoBQ4Bi/gG2Y5+lKNrx/lxPhdgukJbwGkMmHD+iDQD/oLxPfGWZ1wA6/Hc86d7di7fccJbb5R7N/56vAEDvDGwghbBBAAAAAElFTkSuQmCC',
                'fresh': 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAFBElEQVR4Aa2VA7TszBpEd6c7yfiY13q2bdu2bdu2bdu2bdtHGGei7u9l8Ju4tVaNsKtaieJsyA917djNjrzk9z/a/hzwKc6BDGdDpbo/e3i1es3NYPtrrX+1K0B0XAI8rUJtvKA6E+6J/9XV57/I9PX/mGX/A77D2ZQ6xRuFBzgAE+r6ngvO3ODoFVfuV58LyvZPvSs1zt+wP/3W/56YRPnuf3698xGgc45GIChvam/1KqsXnLnYwQvN3nTPhWeulXStIXO0kjb/+vh/zEVue/AZUvPi1f8kgx+ttT8GJGd7BABTvlm5/NX3vlEuM3/TxaUSTdH8+7d9yv/oUGsY6pecJlguMb8z2M7/3Pvd5k+3Pv/DP+y8D/jXWQYESgXXPDh7p/lbHnhcfqh6QV02DFKo4fhnU6hVNIcWNO4fEUEno1sExg2fcGvw73984l8v/M5vN98CJKcbMOXpmdtecvWljasu3fNif4459p+UPx30+f6NF9ChR9bLiaqG0PeY++uA+759g1rHsjal+d2hkJ9dosLar7ff88Wv/euRwPYpAspKlZ+8uvzWix1o3PFyu5YlrSAsrODpt1vk9/tC7vyONbpW+MpN5hkcrnCjLzS5ywe2yX2FlwstDd89EvCTne6HX/aX/90DiE4MeHh95glPm5t7fqWqyBYNa4s+67OGv84FfPlgmUN/6/O4r7ao/zvn+0XjN99/menA48kv/C9hIuRG4TswuaPvK17YbT4NeDaAdwE/uPADGtMPV3VNuuwTzfv8YUbzw1mffxrFdX/X5cH/TPCXA9pHQq7Ycdzxg9sMrBCXNZ5jpMyDQRHqKcV9a1MP/fygf/HCmJuUardaDM2yqiqkoalO+1y3EXD9IMTzFH7FJ1tIiHQKqdCZN1z5rwl/+GWfqKKY3RUEheIkzXt64abl6q2BX5orh+Wr4wMlUKGCqoaZMt5CHVUyJO2EfLODF+dQUtgSeL7H5X4VQS6Id0o4gAOuGJavCWD2G3MIBSiFGAWeQrRGygGqXoIhWHuFx9+pwkkAB9YzlIJMn4SXCTxFmNFmH4ApKVXCAVYgH1uSDNcejJ/7KZLZwoLkbvw9inIuoECGhglCSIFYhIE4H8A0rdtdzlklFlQkSD9HBTHWOZTWSJpDO0H1LcQCiYCVERg1AU9aJwgRMED4n827AOZ3efLrC2bBRaQn2HaGNuDsMCxHlMLlDgq4a2fQdhAJOBA1BmeT1hHD1kJfHD3n+FUa/xbAfDmOPnvrSv2O0negwUqOShwq9MBTkDskLty20BRcIghCJpw0HQzBhZ2li9DKUr4fDz4zCeh/7odp/N3LB6Ur03GQgnQtEqoTA4hB+oIkQgYjeMKkNePWXWfp2Jx2nvHrOPrRr7Pk0wAK4CrFlnrX3MrHpjxvGgAP0JOvRRAL1o3hyaR1xLCxG8HbtoC7bNR8LYk7n8iy2wJfOsXF7o7Vxj1eOr3w+lCpEsJIMrKQAhlCDEQiI/ecK2xpuXHrVhKzlSXZ16x9MPDm071c36Rcu9XTp+ZecNj4xxyQTxYxnrTuU1gsPetonwDOEpppwj/z/G8/FnkS8MEzveEcMv7R+9amH3bdcuWWs57ZOxA32R1CT9x4ngu38rQAx/w3zf73B3Gf+BO8Cvjj6d9wTkdHjH+BS4Wla1zQhFde0PqCGuaK9n4zy9LNLGn+O0//8A/rvrsG3wB+xxno/+N5rMoDguFXAAAAAElFTkSuQmCC',
                'rotten': 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAFZ0lEQVR4Ac1UA5Qj7RYMhwjGtk10upOsbTtr28YoM6uxbRtr29Zv22a9O3q265w6za+uwPtr0Jfo+npGWmuDBzsUmDmYTOYL+GLevwsSCwNmbVzQq02XGbRcZZBWF/VDgMoumc/ni/51dT5PMGK2e8uJ+yR+TYHGSyw6bjI4Uhn9i8zGaNi/rC/SEZqu14a+X3eRRWEnsYNFEV2zmxVwCTRf+fv/CsVCqaFcP5zS6ScQ8vX+qrCugdhW31jHpfvHiUt8LpWdYJHZqEBmgwLZTQoklSpg5Sqd1v+/qZ3xcM3G0GuZdWO+0BYM/yh0iFO+SFdo9mfFnfzMVmw7EvLGnszwDwKUtomWzpJpuzKivslq4nC4gkV6HYcFO0Le0zEQ2/MIBjK9wPXaqPcbLo6hGo3H2YfTUXFyAryibVP+RNzS0WRIZn3El513GFSeY5Fcx/5q7iSZbOYombJOG/nN0SolDpVzCB7kkNt/xj3Mam9KtZLqokRqjRpZTYNRc3Ykxi8JfC4QCoz/wECI0mpj01UFyk+zyGjhkNKoQuQo57Ie426yhTvSGRJRImK4U1FPjcRCySiN14XDFRwSilloiXRFer0KU9YEfUx1sfnD9PjI55SdYlByksORWhZJ5PHymIiPKYopcnuTieuTon44WsVhV2b096M1nicmL/O9ElvA/qIt5ZBUxuJgGaWxkkgRRY/1eEbz8ocRiPVEVpOW+1zKP9brfWwJBy0d2put+GVnGvNrQhGLeGJiCQvyGgeJ9B1JNSpoy5WIp/9jCllM3xAKmbXxvj8/tdQ9oUMcMpfFhn+SSIdIDIml5F05RwIs4sjb35LEY4hT14ciYqTHNz6MwzOXQOsrEkvDWPJewvtroC6xDVDbpx8oYn89VMshsYolT8nbavK8pptKpDQpsSE5Guau8nahjtCFz+cJe8bzr4EicLawN2KlFgbBFtSiW1Ijv87q4JDazCGtpY/NbM81o40MVzJQTHA7ae4snSqxMlLrmeh6UfcY/NnF4BxovnZ5TMhre3Iiv9qaFvHpgaLo7zNau0XZPnJIb+0mS+IsyDByqV5ZnQrElDDYmBL5w+xtQW+rpnlesPSQL/+DiZbbGY/clhb+Sd7xnoPE3mtmO4ucrl5vM0k0u5Mj0to4zaH8ghJVl1WouqRG3dXBaLk1DJ33RuH4gwlIrh4OP7VDqUDUF03wEMei5AYFCfaIEVnkHe8VyyCPS86qUHpWjfLzA9F4YyjiC5U/RI5wur5iT8T7px9NxenHM3DmyWycfzYXF15ocOe1xcisHQtbP/NtNO2hPEtX6ZyY4sivKy5wKD6jQs1lNfI6VVBO9bjoq7TPT6sf/N3Jx5Nw/P5UXH5pDtbsY94X6QlDdQzF0Zu0qvdvv7oYF19aiEsvLcD55wt6ruceaDBoms81O1/z/bzu/R400P5o0fEhaL89FmUnR4MZ59ZG3SEX6Yls1sYwL918ZSF5Nx/XX1mEmhNTYOko2csjWHuaripun4irLy9A15056LgxG81XZhCnY8zCwFfdI2xo8gnd+bJykU4KG+gQa+9lqhGKBEa9q1hgsmBz+PUbJHz2iQZnHmsoCg0mzA19nb65dDvHjHPvKOmaiOKuSUij1CRXjcburEHwYR0vmzlIdvH+FlQTPKpPPZiD1qszUHd+CkU5HbNWRf1I0z+gp72pPQfO8Lm3PFaBRfsZTN8agbCRbu/pGekMobY1/5sGTCwN1Uv2Mh/HFQ3r8WzO+mjYeZi108TKfn84bbzNdjr4W5abOUgTxboiP94/AjIyyD3KrtMl2OaWsZnBnh7P/p0QUcGltiarjC0MD4j1hNG8/yf8BrCAoJdN16WUAAAAAElFTkSuQmCC',
                'full': 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAFK0lEQVR4AZTNQ4DsWAAF0JsXFJIygm/btm3btoXN2LZt27bRtm2nKprGdlr3mYegndA0ocMhV5gQilzdO+CmJ25c9uonL576dtwIaSLQEo/b4aUag/9Ju8CC2SMXvvP8kQ/uuW7Vfdu3bdkxdfLkWZNHKdPO7Z5288wJvRY8eOuORy4cmn4ZgNUpQJF8XWZM6DH7zMEFF7o52bFrZvQ53G/kVNnrZ4WqyiJj0crVM568afkbC4bZ9nf30SMH9vYM7TDg8/C+2y/NffiFOzZ8On6oNM0VFk04esLUSmCodfaKzDRaL/sFvoCd93Xvj5lzV8zZu2XCoQ4BTo7hH7pp3RMrlk9f6g0rdF3BP+AYjYS72VGUGgPG0hES/SgvZlBTrsGqL4TXU0sU0d6dt3N8m4AblOeOwd0fmT1JWuUMjQYIi/rKepSn/IyKrBgwQg9wPAOV6Ql/r/7wSjx0tQJ15dWYMm7IotsPL76Xp2mhVWC34D2y4uj0LXzXYdCqs2GoVRBHzIKnx1BUF1fBrImBFjUg9ekFWktDpLYCFiuDYRlYhKLnDnLt3m8XTrYKjAczla7gYA/2hIpy1FQVorqkGLSgINyrJyJVpYCpw2YzQTu6gqK8cCsKNLMIzpAXLkcAM3jHvFaBCEEDc9fnqNx9A7TPEsDWmjDqMgEOYCUFoVETUakZSE7JBngB4AREc9Nh/ZgG9sbPYLv6PqKa2dAqkMLR8XB5YL70O6wz74E++gmc1/6GyOnXoF33HYw7f4brmVgID/4I9fRLIOc+gLbrbXDXJUB7NgYmKyCGpf9qFUiHlSo8fDfI0H6wiAVU69C/y4P2bgzURz5Bwy3vgn74ezje/hvW+3HQv4gBVanDpCyQwb3geuRupFpmYqtAXl1NTtTnjRBZApFEuF9+GsL9N4MKCiDdJNj3bodt72ZYXYKAT2g8u63xzjMgsghalhAN+CK5tTU5rQIFqppXEBtbClEEGlQwo0bAcWAvYLM3IgEI99zW2O4AFQoBNq7prPHOyP8qK4cEWK4Aip42Y3tFyR5CDJNRsImY09j2t+2wzVJbVY+prmnQSfHp3vMEbBhiY4175dexE4bDfwRMYdKv1R3uvhOzXKA8H2MtqVwOKxUYk7wIBfl8EtZ+gFkssbGmX/vDmcL4HwELa+f9334fmttvwypJNJsjUylMoZjErbFYazBSYotFVDqNms0wSmBjTffX3wdbj3/bKsJWo97W112HtaCnUyRgSwWMUmhrURa01glAA2I6QxnLVtOp1zrA5t8A1Pv9miqXkPkCejzBAKZcTEz11sgatJLoUikB6MkUlSsgqxVqg/4fOze77mTSWksp1DVXI12PxKRYRmuJwiSQBBZDJSA8DxOXDYUQncm4uRMwULI38YOZufEGhOsiAV0uoZRBaoNKAApVKiKAyHFRcdlpMFoMpRzsBDgi6nmDgW/vuQfpeFjAlEoordFSIqVAJi0ooxOAA/fchT8ceI4QvZ2AhWXS/O67YD0eI6OQDKCvvZZIa1Q6g8pkENpgr7mWJC/cEE4m1L75NphZO9oJAKKfzp/73Dt5kmWrzeqzL5GLBWo7XZ0hdjjEpMAs5qzjvFWzjXfyFHvOn/sCiP4LgO/Wq9ffN+L5oF4T/UceZ/X9D6TSsHzgYRYPPJQA5j/8RPfRx/HjMh8Z+eK369Wr/+fQX705Dp58ehrc+7YMXz6wWR88G4U/n2+1m6earT+OhZuzezerve+J8JVnp8F9b4z9J4DV3xn9CYgbvHRBBzqoAAAAAElFTkSuQmCC',
                'spilled': 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAEXklEQVR4Ae2UQ6MjWRiG33NOpVJIUhX7KpdtjW3btpfzG2Y9mxE2Y9tm27Z9jSRlTKaGbaz7LfP5jBM6kgiOQ5SCyxTFCeOnpa9L5sOtS2b2vw7gexxE3GHpFEwQOSUS4zOpjFpKZ5XmbE5tbatUWjip2gZhRw+ciBKLRcd/8/76YQALD+sBH2aR7smpyxvfd2Tz6VJzU1ux0trekkwlE+lkTpEkWTbtKtGMUSxa/wH29m3Gip+SsHSKbPeueW89t/JyAEMHBSTSQuW6+5tePfusc87oKJ0Lx7VQ1QYwPLYLo7VeaMYQdHMMrufAhw9BYujfImPl7zI8l6BtiubPn7PkTgBvHQAgBPS2J7o/PPW8wrXETsL3AI6FIAoKZFFBTM4iKmcgNc55TsacFW9i9+AibFqQwe6NPBgF5LgNHWtfBPDoPjkIiyxWaIpMa+4MnT2t63JMb38UPjzwnADWgOyvmjaE35a8ANsGasMMjPoglMDQGMS00PnF2xsUAKP/Alo6Yme19agXqaqY6O3rxXztUxjWGCy7Bt2swrQ12LYRbI5nw3bq0N29IE4EpkZAGAAgCBPxWJLjiLQPIF2QxmcL0kT4PFatmwutPhOUAoRQUMYQHAkJzhnh4MMGEz24dgi+R0EI4CPYAT4VKSP7uM01SjArRbhUrabjunOfQnvTGbBtG5RSMEIARkB8EkD4sIB122bhk9+ehO+GIIoyQHzADwBgjOcIAdsHYFtu3bY93bE89A/ugcRvhuvaoIwDoyzYaLBRCEIMtfoIPN8DYRxURQGhPnxQ+B6BSTkfjWUfQHXE2l0btXdnCyK+/vVpGIYZWEUaG0BAKQEJQkRBwMCFGGQlFHgkRRX4YKAE4BqgvjqxPM939gEM9hoblYTWUqpwmDHpBkysXIKRai8MqwbTqsO2dZh2HYb5Z+J1GNYoeodXgcLGxHYeYeZAtxXsHCLQBrQR1/GNfQDbN47NMgyn2j4+fJ9ujGQkMYGonIYgRMCHJHCcEPQECEGIA6q1Pjz79r0Yre3E2VNGkRHqsHgev65T4Lqt2rd0g3XQTr705uaXuyZGH5T4JCgNwXHNv5stCllqQKUkVKUQHOev+BBbdy3Hw1fciS41jj2bF4AQAeFkS+/Fd794NoD1+Fv/ZnzXlvpsQUa+p3ty1xnTb2PlwkSSTVQg8BEYZg39Q9uweccCrNn4E+raACyXQIaBKc05REsTURvYiWg8JYyf0Fnp7xvEgqVbN45VdYfsO4YJpyb5rkxO6Sw3FdtLTbm2YqnU1N7W1dwYd4lYLK6KgiQ2QomvZ74Es7oV906ahpbWqUDYgM8SQSn7zgC+XUA++fHXxT+Qo5n9gsipUYXPp9JqUyIdbS2VcxXGG20O65vQU0hHWtTSxrOnTu+CuUsaHBrarVaupG99OPPNWXOXzyI4ToVFFm/rjF1BeGRH99o/P3DLRVcrvB6fu3DtPCtU1mbNXTFzeGRsGCd0JP0BLHO0MJZ4Kw0AAAAASUVORK5CYII='
            };
            // Currently no way to know if it's certified or not
            let fresh;
            if (parseInt(tomato_score) >= 60)
                fresh = 'fresh';
            else
                fresh = 'rotten';
            const tomato_url = data.tomatoURL.replace('http://', 'https://');
            ratings.insertAdjacentHTML('beforeend',
                "<a href=" + tomato_url + " target=_blank style='background:none'><span style='background: url(data:image/png;base64," + tomatoimg[fresh] + ") no-repeat; background-size: cover; width: 18px; height: 18px; margin: 0 2px; vertical-align: middle; display: inline-block'></span></a>" +
                "<span style='vertical-align: middle; display: inline-block; line-height: 18px'>" + tomato_score + "</span>"
            );
            if (!isEmpty(data.tomatoUserMeter)) {
                let userimage;
                if (parseFloat(data.tomatoUserRating) >= 3.5)
                    userimage = "full";
                else
                    userimage = "spilled";

                ratings.insertAdjacentHTML('beforeend',
                    "<a href=" + tomato_url + " target=_blank style='background:none'><span style='background: url(data:image/png;base64," + tomatoimg[userimage] + ") no-repeat; background-size: cover; width: 18px; height: 18px; margin: 0 2px; vertical-align: middle; display: inline-block'></span></a>" +
                    "<span style='vertical-align: middle; display: inline-block; line-height: 18px'>" + data.tomatoUserMeter + "%</span>"
                );
            }
        }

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
