/**
 * Módulo de regras puras do Leite Colaborativo — Cockpit Agro (Fazenda WM de Jesus)
 * Vigência de preço, detecção de dias faltantes, duplicidade, médias e formatação pt-BR.
 */

import {
    parseFlexibleDate,
    parseCurrencyBR,
    formatDateBR,
    normalizeLeiteRecord
} from './finance-utils.js';

export const DEFAULT_EFFECTIVE_DATE = '2026-11-26';
export const DEFAULT_EFFECTIVE_PRICE = 2.50;
export const AFTERNOON_MILKING_CUTOFF_HOUR = 19;

export function toLocalIsoDate(value) {
    const dt = parseFlexibleDate(value);
    if (!dt) return '';
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

export function formatDayMonthBR(dateIso) {
    if (!dateIso || typeof dateIso !== 'string') return '--/--';
    const match = dateIso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return formatDateBR(dateIso).slice(0, 5);
    return `${match[3]}/${match[2]}`;
}

export function getMonthRangeIso(year, monthIndex) {
    const first = new Date(Number(year), Number(monthIndex), 1, 12, 0, 0);
    const last = new Date(Number(year), Number(monthIndex) + 1, 0, 12, 0, 0);
    return {
        startIso: toLocalIsoDate(first),
        endIso: toLocalIsoDate(last)
    };
}

export function formatMoneyBR(value) {
    const formatted = (Number(value) || 0).toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL'
    });
    return formatted.replace(/\u00A0/g, ' ');
}

export function formatDecimalBR(value, decimals = 1) {
    return (Number(value) || 0).toLocaleString('pt-BR', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
    });
}

export function formatLitersBR(value, { minDecimals = 0, maxDecimals = 1 } = {}) {
    const formatted = (Number(value) || 0).toLocaleString('pt-BR', {
        minimumFractionDigits: minDecimals,
        maximumFractionDigits: maxDecimals
    });
    return `${formatted} L`;
}

/**
 * Normaliza o histórico de vigências de preço do leite.
 * Se não houver histórico salvo no Firestore, garante R$ 2,50/L a partir de 26/11/2026
 * e preserva eventual preço legado (ex.: R$ 2,00/L) para datas retroativas anteriores.
 */
export function normalizePriceHistory(rawHistory = [], legacyDefaultPrice = null) {
    const map = new Map();

    if (Array.isArray(rawHistory)) {
        rawHistory.forEach(entry => {
            const iso = toLocalIsoDate(entry?.effectiveDate || entry?.dataVigencia || entry?.date);
            const price = parseCurrencyBR(entry?.price ?? entry?.preco);
            if (iso && price > 0) {
                map.set(iso, { effectiveDate: iso, price });
            }
        });
    }

    if (map.size === 0) {
        const legacy = parseCurrencyBR(legacyDefaultPrice);
        if (legacy > 0 && Math.abs(legacy - DEFAULT_EFFECTIVE_PRICE) > 0.001) {
            map.set('2000-01-01', { effectiveDate: '2000-01-01', price: legacy });
        }
        map.set(DEFAULT_EFFECTIVE_DATE, {
            effectiveDate: DEFAULT_EFFECTIVE_DATE,
            price: DEFAULT_EFFECTIVE_PRICE
        });
    }

    return Array.from(map.values()).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
}

export function upsertPriceRule(rawHistory = [], effectiveDate, price, legacyDefaultPrice = null) {
    const iso = toLocalIsoDate(effectiveDate);
    const numPrice = parseCurrencyBR(price);
    if (!iso || numPrice <= 0) {
        throw new Error('Informe uma data de vigência e um preço válidos.');
    }
    const base = normalizePriceHistory(rawHistory, legacyDefaultPrice);
    const map = new Map(base.map(r => [r.effectiveDate, r]));
    map.set(iso, { effectiveDate: iso, price: numPrice });
    return Array.from(map.values()).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
}

/**
 * Resolve o preço vigente para uma data específica (YYYY-MM-DD).
 * Mudanças futuras nunca alteram lançamentos passados.
 */
export function resolveEffectiveMilkPrice(dateIso, rawHistory = [], legacyDefaultPrice = null) {
    const history = normalizePriceHistory(rawHistory, legacyDefaultPrice);
    const targetIso = toLocalIsoDate(dateIso) || toLocalIsoDate(new Date());

    let matched = null;
    for (const rule of history) {
        if (rule.effectiveDate <= targetIso) {
            matched = rule;
        } else {
            break;
        }
    }

    if (matched) {
        return {
            price: matched.price,
            effectiveDate: matched.effectiveDate,
            isFallback: false
        };
    }

    // Data anterior à primeira vigência cadastrada
    const earliest = history[0];
    return {
        price: earliest ? earliest.price : DEFAULT_EFFECTIVE_PRICE,
        effectiveDate: earliest ? earliest.effectiveDate : DEFAULT_EFFECTIVE_DATE,
        isFallback: true
    };
}

/**
 * Normaliza um registro do Firestore para uso completo no módulo Leite Colaborativo.
 * Garante Ano, Mes (1..12), dateIso e suporte a dias marcados como `semOrdenha`.
 */
export function normalizeMilkEntry(docId, raw = {}) {
    const base = normalizeLeiteRecord(docId, raw);
    const dataObj = base.dataObj || new Date();
    const dateIso = toLocalIsoDate(dataObj);
    const semOrdenha = Boolean(raw.semOrdenha || raw.sem_ordenha);
    const motivoSemOrdenha = String(raw.motivoSemOrdenha || raw.motivo_sem_ordenha || '').trim();

    const manha = semOrdenha ? 0 : base.manha;
    const tarde = semOrdenha ? 0 : base.tarde;
    const total = semOrdenha ? 0 : base.litros;
    const preco = base.preco;
    const faturamento = semOrdenha ? 0 : base.faturamento;

    return {
        ...raw,
        docId,
        dateIso,
        Data: dataObj,
        dataObj,
        Ano: dataObj.getFullYear(),
        Mes: dataObj.getMonth() + 1,
        Manha: manha,
        Tarde: tarde,
        Producao_Total: total,
        litros: total,
        Preco_Venda: preco,
        preco,
        Total_Venda: faturamento,
        faturamento,
        semOrdenha,
        motivoSemOrdenha,
        Observacoes: raw.Observacoes || (semOrdenha && motivoSemOrdenha ? `Sem ordenha: ${motivoSemOrdenha}` : '')
    };
}

export function findDuplicateMilkRecord(records = [], dateIso) {
    const targetIso = toLocalIsoDate(dateIso);
    if (!targetIso) return null;
    return records.find(r => r.dateIso === targetIso || r.docId === targetIso) || null;
}

export function formatDuplicateConfirmMessage(existingRecord) {
    if (!existingRecord) return '';
    const dataBr = formatDateBR(existingRecord.Data || existingRecord.dateIso);
    if (existingRecord.semOrdenha) {
        return `Já existe um registro de SEM ORDENHA em ${dataBr} (Motivo: ${existingRecord.motivoSemOrdenha || 'não informado'}).\n\nDeseja substituir este registro?`;
    }
    return [
        `Já existe lançamento de leite para ${dataBr}:`,
        `• Manhã: ${formatLitersBR(existingRecord.Manha, { minDecimals: 1, maxDecimals: 1 })}`,
        `• Tarde: ${formatLitersBR(existingRecord.Tarde, { minDecimals: 1, maxDecimals: 1 })}`,
        `• Total: ${formatLitersBR(existingRecord.Producao_Total, { minDecimals: 1, maxDecimals: 1 })}`,
        `• Preço: ${formatMoneyBR(existingRecord.Preco_Venda)}/L`,
        '',
        'Deseja substituir este lançamento pelos novos valores?'
    ].join('\n');
}

/**
 * Identifica dias sem lançamento no mês informado.
 * Para o mês corrente, verifica do dia 1 até ontem — e também HOJE quando já passou
 * do horário da ordenha da tarde (>= 19h por padrão).
 * Dias com produção > 0 ou marcados como `semOrdenha: true` não são considerados faltantes.
 */
export function findMissingMilkDays(records = [], year, monthIndex, referenceDate = new Date(), { afterMilkingHour = AFTERNOON_MILKING_CUTOFF_HOUR } = {}) {
    const y = Number(year);
    const m = Number(monthIndex);
    const ref = referenceDate instanceof Date
        ? referenceDate
        : (parseFlexibleDate(referenceDate) || new Date());
    const refYear = ref.getFullYear();
    const refMonth = ref.getMonth();
    const refDay = ref.getDate();
    const refHour = ref.getHours();

    const daysInMonth = new Date(y, m + 1, 0).getDate();
    let lastDayToCheck = daysInMonth;

    if (y > refYear || (y === refYear && m > refMonth)) {
        return { missingDates: [], yesterdayIso: '', yesterdayMissing: false, todayIso: '', todayMissing: false, count: 0 };
    }
    if (y === refYear && m === refMonth) {
        lastDayToCheck = refHour >= afterMilkingHour ? refDay : (refDay - 1);
    }

    if (lastDayToCheck < 1) {
        return { missingDates: [], yesterdayIso: '', yesterdayMissing: false, todayIso: '', todayMissing: false, count: 0 };
    }

    const covered = new Set();
    records.forEach(r => {
        if (!r || !r.dateIso) return;
        if (r.semOrdenha || (Number(r.Producao_Total ?? r.litros ?? 0) > 0)) {
            covered.add(r.dateIso);
        }
    });

    const missingDates = [];
    for (let day = 1; day <= lastDayToCheck; day++) {
        const iso = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        if (!covered.has(iso)) {
            missingDates.push(iso);
        }
    }

    const yesterday = new Date(refYear, refMonth, refDay - 1, 12, 0, 0);
    const yesterdayIso = toLocalIsoDate(yesterday);
    const yesterdayMissing = missingDates.includes(yesterdayIso);
    const todayIso = toLocalIsoDate(new Date(refYear, refMonth, refDay, 12, 0, 0));
    const todayMissing = missingDates.includes(todayIso);

    return {
        missingDates,
        yesterdayIso,
        yesterdayMissing,
        todayIso,
        todayMissing,
        count: missingDates.length
    };
}

/**
 * Calcula totais e as duas médias explícitas para o período [startIso, endIso]:
 * - Média por dia lançado (somente dias com ordenha/produção)
 * - Média por dia calendário do período (dias corridos até min(endIso, referenceDate))
 */
export function calculateMilkAverages(records = [], startIso, endIso, referenceDate = new Date()) {
    const startDate = parseFlexibleDate(startIso);
    const endDate = parseFlexibleDate(endIso);
    const refDate = parseFlexibleDate(referenceDate) || new Date();

    const filtered = records.filter(r => {
        const iso = r?.dateIso || toLocalIsoDate(r?.Data || r?.dataObj);
        if (!iso) return false;
        if (startIso && iso < startIso) return false;
        if (endIso && iso > endIso) return false;
        return true;
    });

    const productive = filtered.filter(r => !r.semOrdenha && (Number(r.Producao_Total ?? r.litros ?? 0) > 0));
    const semOrdenhaCount = filtered.filter(r => r.semOrdenha).length;

    const totalLitros = productive.reduce((acc, r) => acc + (Number(r.Producao_Total ?? r.litros ?? 0)), 0);
    const totalReceita = productive.reduce((acc, r) => acc + (Number(r.Total_Venda ?? r.faturamento ?? 0)), 0);
    const diasLancados = productive.length;

    let diasCalendario = 0;
    if (startDate && endDate) {
        const refMid = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate(), 12, 0, 0);
        const startMid = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate(), 12, 0, 0);
        const endMid = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate(), 12, 0, 0);
        const effectiveEnd = endMid > refMid ? refMid : endMid;

        if (effectiveEnd >= startMid) {
            diasCalendario = Math.floor((effectiveEnd - startMid) / (1000 * 60 * 60 * 24)) + 1;
        }
    } else if (diasLancados > 0) {
        diasCalendario = diasLancados;
    }

    const mediaDiaLancado = diasLancados > 0 ? totalLitros / diasLancados : 0;
    const mediaDiaCalendario = diasCalendario > 0 ? totalLitros / diasCalendario : 0;

    return {
        filtered,
        totalLitros,
        totalReceita,
        diasLancados,
        diasSemOrdenha: semOrdenhaCount,
        diasCalendario,
        mediaDiaLancado,
        mediaDiaCalendario
    };
}
