/**
 * Módulo de regras puras do Rebanho & Gado Pro — Cockpit Agro (Fazenda WM de Jesus)
 * Calculadora de venda (arroba líquida), regras de nascimento, transições de status
 * e motor de saneamento assistido (somente leitura sobre os dados existentes).
 */

import {
    parseFlexibleDate,
    parseCurrencyBR,
    formatDateBR
} from './finance-utils.js';

export const MAX_PLAUSIBLE_STAGE_DAYS = 450;
export const RECENT_BIRTH_LACTATION_DAYS = 60;
export const KG_PER_NET_ARROBA = 30;

function normalizeUpper(str) {
    return str
        ? String(str).toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim()
        : '';
}

/**
 * Fonte única de verdade para o sexo do animal.
 * Nunca presume Fêmea quando vazio: retorna 'MACHO', 'FEMEA' ou 'A CONFIRMAR'.
 */
export function normalizeAnimalSex(rawTipo) {
    const u = normalizeUpper(rawTipo);
    if (!u || u === 'A CONFIRMAR' || u === 'N/D' || u === 'INDEFINIDO' || u === 'DESCONHECIDO' || u === '-') {
        return 'A CONFIRMAR';
    }
    if (u === 'MACHO' || u === 'M' || u.startsWith('MACH')) return 'MACHO';
    if (u === 'FEMEA' || u === 'F' || u.startsWith('FEM')) return 'FEMEA';
    return 'A CONFIRMAR';
}

export function formatAnimalSexLabel(rawTipo) {
    const norm = normalizeAnimalSex(rawTipo);
    if (norm === 'MACHO') return 'Macho';
    if (norm === 'FEMEA') return 'Fêmea';
    return 'A confirmar';
}

function toMidday(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0);
}

/**
 * Calcula arroba líquida (peso bruto ÷ 30) e valor total (arrobas × preço/@).
 */
export function calculateCattleSaleValue(pesoBrutoKg, precoArroba) {
    const peso = parseCurrencyBR(pesoBrutoKg);
    const preco = parseCurrencyBR(precoArroba);
    if (peso <= 0 || preco <= 0) {
        return { pesoBrutoKg: Math.max(0, peso), precoArroba: Math.max(0, preco), arrobasLiquidas: 0, valorTotal: 0 };
    }
    const arrobasLiquidas = peso / KG_PER_NET_ARROBA;
    const valorTotal = Math.round(arrobasLiquidas * preco * 100) / 100;
    return {
        pesoBrutoKg: peso,
        precoArroba: preco,
        arrobasLiquidas: Math.round(arrobasLiquidas * 100) / 100,
        valorTotal
    };
}

/**
 * Sugere ID do bezerro no padrão da fazenda: F + número da mãe (ex.: 097 -> F097).
 */
export function suggestCalfId(motherId = '') {
    const raw = String(motherId || '').toUpperCase().trim();
    if (!raw) return '';
    if (raw.startsWith('F') && /^F\d+/.test(raw)) return raw;
    const digitsMatch = raw.match(/(\d+[A-Z]?)$/);
    if (digitsMatch) return `F${digitsMatch[1]}`;
    return `F${raw.replace(/^VACA[-_\s]*/i, '')}`;
}

/**
 * Decide se a mãe deve entrar automaticamente em lactação após o parto.
 * Só entra automaticamente se o nascimento for recente (<= 60 dias).
 * Em partos retroativos (> 60 dias), requer confirmação explícita do usuário.
 */
export function shouldMotherEnterLactation(birthDateIso, referenceDate = new Date(), maxDays = RECENT_BIRTH_LACTATION_DAYS) {
    const birthDt = parseFlexibleDate(birthDateIso);
    const refDt = parseFlexibleDate(referenceDate) || new Date();
    if (!birthDt) {
        return { autoLactation: false, isRetroactive: true, daysAgo: null };
    }
    const diffDays = Math.floor((toMidday(refDt) - toMidday(birthDt)) / 86400000);
    const isRetroactive = diffDays > maxDays;
    return {
        autoLactation: diffDays >= 0 && !isRetroactive,
        isRetroactive,
        daysAgo: diffDays
    };
}

/**
 * Valida coerência de transição de status produtivo e datas:
 * LACTAÇÃO -> SECA -> PARTO -> LACTAÇÃO.
 */
export function validateStatusTransition(currentStatus, targetStatus, lastEventDate, newEventDate) {
    const cur = normalizeUpper(currentStatus);
    const tgt = normalizeUpper(targetStatus);
    const lastDt = parseFlexibleDate(lastEventDate);
    const newDt = parseFlexibleDate(newEventDate);
    const warnings = [];

    if (!newDt) {
        return { valid: false, warnings: ['Informe uma data válida para o evento.'] };
    }

    if (lastDt && toMidday(newDt) < toMidday(lastDt)) {
        warnings.push(`A nova data (${formatDateBR(newDt)}) é anterior à última data registrada (${formatDateBR(lastDt)}).`);
    }

    if (cur.includes('SECA') && tgt.includes('SECA')) {
        warnings.push('Animal já está com status SECA.');
    }
    if (cur.includes('LACTA') && tgt.includes('LACTA')) {
        warnings.push('Animal já está em LACTAÇÃO.');
    }

    return {
        valid: true,
        warnings
    };
}

/**
 * Avalia alertas de lactação/seca ignorando animais com `data_desconhecida: true`
 * ou sem data, evitando alertas fictícios e informando quantos ficaram fora do cálculo.
 */
export function evaluateLactationAlerts(ativos = [], referenceDate = new Date()) {
    const refMid = toMidday(parseFlexibleDate(referenceDate) || new Date());
    const alertasSecagem = [];
    const cronograma = [];
    let ignoradosSemData = 0;

    ativos.forEach(a => {
        const st = normalizeUpper(a.status_produtivo);
        const isLact = st.includes('LACTA');
        const isSeca = st.includes('SECA');
        if (!isLact && !isSeca) return;

        const statusLabel = isLact ? 'LACTAÇÃO' : 'SECA';
        if (a.data_desconhecida) {
            ignoradosSemData++;
            cronograma.push({
                id: a.id,
                status: statusLabel,
                diasNum: -1,
                diasStr: 'Data desconhecida',
                dataDesconhecida: true
            });
            return;
        }

        const dt = parseFlexibleDate(a.data_evento);
        if (!dt) {
            ignoradosSemData++;
            cronograma.push({
                id: a.id,
                status: statusLabel,
                diasNum: -1,
                diasStr: 'Data N/D',
                dataDesconhecida: false
            });
            return;
        }

        const dias = Math.floor((refMid - toMidday(dt)) / 86400000);
        const implausivel = dias > MAX_PLAUSIBLE_STAGE_DAYS || dias < 0;

        if (isLact && dias > 300 && dias <= MAX_PLAUSIBLE_STAGE_DAYS) {
            alertasSecagem.push({ id: a.id, dias });
        }

        cronograma.push({
            id: a.id,
            status: statusLabel,
            diasNum: dias,
            diasStr: implausivel ? `${dias} dias (revisar)` : `${dias} dias`,
            implausivel
        });
    });

    return {
        alertasSecagem,
        cronograma,
        ignoradosSemData
    };
}

/**
 * Monta a lista de pendências do Saneamento Assistido (somente leitura):
 * - DATA_ND: vaca em lactação/seca sem data_evento (e não marcada como data_desconhecida)
 * - STAGE_OVER_450: lactação ou seca > 450 dias
 * - SEXO_PENDENTE: animal sem sexo ou com sexo "A CONFIRMAR"
 * - BAIXA_SEM_DATA: animal baixado sem data_saida
 * - VENDA_SEM_VALOR: animal vendido sem valor_venda estruturado (> 0)
 * - STATUS_INCOERENTE: data_evento no futuro (> hoje)
 */
export function buildHerdSanitationList(ativos = [], baixados = [], referenceDate = new Date()) {
    const refMid = toMidday(parseFlexibleDate(referenceDate) || new Date());
    const issues = [];

    ativos.forEach(a => {
        if (a.classificacao === 'SUBSTITUICAO') return;
        const st = normalizeUpper(a.status_produtivo);
        const sexo = normalizeAnimalSex(a.tipo);

        if (sexo === 'A CONFIRMAR') {
            issues.push({
                id: a.id,
                animal: a,
                scope: 'ATIVO',
                type: 'SEXO_PENDENTE',
                label: 'Sexo não classificado / a confirmar',
                detail: `Atual: ${a.tipo ? a.tipo : 'vazio (a confirmar)'}`
            });
        }

        if (st.includes('LACTA') || st.includes('SECA')) {
            if (!a.data_desconhecida) {
                const dt = parseFlexibleDate(a.data_evento);
                if (!dt) {
                    issues.push({
                        id: a.id,
                        animal: a,
                        scope: 'ATIVO',
                        type: 'DATA_ND',
                        label: `${st.includes('LACTA') ? 'Lactação' : 'Seca'} com data N/D`,
                        detail: 'Informe a data do último evento ou marque como "Data desconhecida".'
                    });
                } else {
                    const dias = Math.floor((refMid - toMidday(dt)) / 86400000);
                    if (dias > MAX_PLAUSIBLE_STAGE_DAYS) {
                        issues.push({
                            id: a.id,
                            animal: a,
                            scope: 'ATIVO',
                            type: 'STAGE_OVER_450',
                            label: `${st.includes('LACTA') ? 'Lactação' : 'Seca'} há ${dias} dias (> 450d)`,
                            detail: `Última data: ${formatDateBR(dt)} — revisar status ou data.`
                        });
                    } else if (dias < 0) {
                        issues.push({
                            id: a.id,
                            animal: a,
                            scope: 'ATIVO',
                            type: 'STATUS_INCOERENTE',
                            label: 'Status com data futura incoerente',
                            detail: `Data registrada: ${formatDateBR(dt)}`
                        });
                    }
                }
            }
        }
    });

    baixados.forEach(a => {
        const st = normalizeUpper(a.status_produtivo);
        const dtSaida = parseFlexibleDate(a.data_saida);

        if (!dtSaida) {
            issues.push({
                id: a.id,
                animal: a,
                scope: 'BAIXADO',
                type: 'BAIXA_SEM_DATA',
                label: 'Baixa sem data registrada',
                detail: `Motivo: ${a.status_produtivo || 'Baixado'}`
            });
        }

        if (st.includes('VENDIDO')) {
            const val = parseCurrencyBR(a.valor_venda ?? a.valor_baixa ?? a.preco_venda ?? 0);
            if (val <= 0) {
                issues.push({
                    id: a.id,
                    animal: a,
                    scope: 'BAIXADO',
                    type: 'VENDA_SEM_VALOR',
                    label: 'Venda sem valor estruturado',
                    detail: a.obs_saida ? `Obs: ${a.obs_saida}` : 'Preencha peso/arroba ou valor total para consolidar no Financeiro.'
                });
            }
        }
    });

    return issues;
}

function toIsoYmd(value) {
    const dt = parseFlexibleDate(value);
    if (!dt) return '';
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function defaultArchiveCheck(entry, refDate) {
    if (!entry || entry.ativo === false) return false;
    if (entry.adiar_ate) {
        const refIso = toIsoYmd(refDate);
        return Boolean(refIso && refIso < entry.adiar_ate);
    }
    return true;
}

/**
 * Fonte única de verdade para Saneamento do Rebanho (usada tanto na aba Saneamento
 * de registro_animais.html quanto na Caixa de Pendências em pendencias.html).
 * Respeita o mesmo `archivedMap` (`inbox_archived`), garantindo contagens idênticas.
 */
export function buildUnifiedHerdSanitation({
    ativos = [],
    baixados = [],
    archivedMap = {},
    cutoffDateIso = null,
    referenceDate = new Date()
} = {}) {
    const refDt = parseFlexibleDate(referenceDate) || new Date();
    const isArchived = (key) => defaultArchiveCheck(archivedMap?.[key], refDt);
    const allIssues = buildHerdSanitationList(ativos, baixados, refDt);

    const recentActionableSex = [];
    const buckets = {
        SAN_DATA_ND: {
            id: 'SAN_DATA_ND',
            tipo: 'SAN_DATA_ND',
            issueType: 'DATA_ND',
            modulo: 'Rebanho',
            items: []
        },
        SAN_OVER_450: {
            id: 'SAN_OVER_450',
            tipo: 'SAN_OVER_450',
            issueType: 'STAGE_OVER_450',
            modulo: 'Rebanho',
            items: []
        },
        SAN_SEXO_ANTIGO: {
            id: 'SAN_SEXO_ANTIGO',
            tipo: 'SAN_SEXO_ANTIGO',
            issueType: 'SEXO_PENDENTE',
            modulo: 'Rebanho',
            items: []
        },
        SAN_BAIXA_SEM_DATA: {
            id: 'SAN_BAIXA_SEM_DATA',
            tipo: 'SAN_BAIXA_SEM_DATA',
            issueType: 'BAIXA_SEM_DATA',
            modulo: 'Rebanho',
            items: []
        },
        SAN_VENDA_SEM_VALOR: {
            id: 'SAN_VENDA_SEM_VALOR',
            tipo: 'SAN_VENDA_SEM_VALOR',
            issueType: 'VENDA_SEM_VALOR',
            modulo: 'Rebanho',
            items: []
        }
    };

    allIssues.forEach(issue => {
        const itemKey = `rebanho_${issue.type.toLowerCase()}_${issue.id}`;
        if (isArchived(itemKey)) return;

        if (issue.type === 'SEXO_PENDENTE') {
            const nascIso = toIsoYmd(issue.animal?.nascimento);
            if (cutoffDateIso && nascIso && nascIso >= cutoffDateIso) {
                const actionKey = `rebanho_sexo_${issue.id}`;
                if (!isArchived(actionKey)) {
                    recentActionableSex.push({ ...issue, archiveKey: actionKey, nascIso });
                }
                return;
            }
            buckets.SAN_SEXO_ANTIGO.items.push({
                id: issue.id,
                archiveKey: itemKey,
                titulo: `Animal ${issue.id}`,
                detalhe: issue.detail,
                issue
            });
            return;
        }

        if (issue.type === 'DATA_ND') {
            buckets.SAN_DATA_ND.items.push({ id: issue.id, archiveKey: itemKey, titulo: `Animal ${issue.id}`, detalhe: issue.label, issue });
        } else if (issue.type === 'STAGE_OVER_450') {
            buckets.SAN_OVER_450.items.push({ id: issue.id, archiveKey: itemKey, titulo: `Animal ${issue.id}`, detalhe: issue.label, issue });
        } else if (issue.type === 'BAIXA_SEM_DATA') {
            buckets.SAN_BAIXA_SEM_DATA.items.push({ id: issue.id, archiveKey: itemKey, titulo: `Animal ${issue.id}`, detalhe: issue.detail, issue });
        } else if (issue.type === 'VENDA_SEM_VALOR') {
            buckets.SAN_VENDA_SEM_VALOR.items.push({ id: issue.id, archiveKey: itemKey, titulo: `Animal ${issue.id}`, detalhe: issue.detail, issue });
        }
    });

    const titles = {
        SAN_DATA_ND: (n) => `${n} ${n === 1 ? 'vaca sem data de referência' : 'vacas sem data de referência'} (N/D)`,
        SAN_OVER_450: (n) => `${n} ${n === 1 ? 'lactação/seca acima de 450 dias' : 'lactações/secas acima de 450 dias'}`,
        SAN_SEXO_ANTIGO: (n) => `${n} ${n === 1 ? 'animal sem sexo classificado' : 'animais sem sexo classificado'}`,
        SAN_BAIXA_SEM_DATA: (n) => `${n} ${n === 1 ? 'baixa sem data registrada' : 'baixas sem data registrada'}`,
        SAN_VENDA_SEM_VALOR: (n) => `${n} ${n === 1 ? 'venda antiga sem valor estruturado' : 'vendas antigas sem valor estruturado'}`
    };

    const activeGroups = Object.values(buckets)
        .filter(g => g.items.length > 0 && !isArchived(g.id))
        .map(g => ({
            ...g,
            count: g.items.length,
            titulo: titles[g.id](g.items.length)
        }));

    const archivedGroups = Object.values(buckets)
        .filter(g => g.items.length > 0 && isArchived(g.id))
        .map(g => ({
            ...g,
            count: g.items.length,
            titulo: titles[g.id](g.items.length),
            archiveEntry: archivedMap[g.id]
        }));

    const activeIssuesFlat = [
        ...recentActionableSex,
        ...activeGroups.flatMap(g => g.items.map(i => i.issue))
    ];

    return {
        recentActionableSex,
        activeGroups,
        archivedGroups,
        activeIssuesFlat,
        totalActiveCount: activeIssuesFlat.length
    };
}
