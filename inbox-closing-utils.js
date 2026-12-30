/**
 * Módulo 7 — Caixa de Pendências Acionável, Saneamento Agrupado, Arquivamento,
 * Relatório Mensal e Fechamento Mensal — Cockpit Agro (Fazenda WM de Jesus)
 */

import {
    parseFlexibleDate,
    formatDateBR,
    formatCurrencyBRL,
    MONTH_NAMES_PT
} from './finance-utils.js';
import { findMissingMilkDays, formatDayMonthBR } from './milk-utils.js';
import { buildUnifiedHerdSanitation } from './herd-utils.js';
import { buildOpenReceivablesList, findSuggestedDuplicateCustomerPairs } from './eggs-utils.js';
import { filterValidBankPending } from './expenses-utils.js';

export const AGING_THRESHOLD_DAYS = 7;

export const SEVERITY = {
    CRITICA: 'critica',
    ATENCAO: 'atencao',
    SANEAMENTO: 'saneamento'
};

const SEVERITY_RANK = {
    [SEVERITY.CRITICA]: 3,
    [SEVERITY.ATENCAO]: 2,
    [SEVERITY.SANEAMENTO]: 1
};

export function getMonthKey(year, monthIndex) {
    return `${Number(year)}-${String(Number(monthIndex) + 1).padStart(2, '0')}`;
}

export function getDefaultCutoffIso(year, monthIndex) {
    return `${Number(year)}-${String(Number(monthIndex) + 1).padStart(2, '0')}-01`;
}

export function getMonthKeyFromDate(value) {
    const dt = parseFlexibleDate(value);
    if (!dt) return '';
    return getMonthKey(dt.getFullYear(), dt.getMonth());
}

function toIsoDate(value) {
    const dt = parseFlexibleDate(value);
    if (!dt) return '';
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function diffDaysFromRef(dateVal, refDate) {
    const dt = parseFlexibleDate(dateVal);
    const ref = parseFlexibleDate(refDate) || new Date();
    if (!dt) return 0;
    const refMid = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate(), 12, 0, 0);
    const dtMid = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 12, 0, 0);
    return Math.max(0, Math.floor((refMid - dtMid) / 86400000));
}

/**
 * Estrutura padronizada de rascunho de lançamento externo (WhatsApp / Muse / App).
 */
export function createDraftEntry({
    id = null,
    origem = 'WhatsApp',
    autor = 'Sócio',
    tipo = 'leite',
    resumo = '',
    dados = {},
    valor = null,
    now = new Date()
}) {
    const dt = now instanceof Date ? now : new Date(now);
    const allowedTypes = ['leite', 'despesa', 'nascimento', 'baixa', 'ovos'];
    const normalizedType = allowedTypes.includes(tipo) ? tipo : 'leite';

    return {
        id: id || `draft_${dt.getTime()}`,
        origem: String(origem || 'Externo').trim(),
        autor: String(autor || 'Não informado').trim(),
        tipo: normalizedType,
        resumo: String(resumo || `Rascunho (${normalizedType})`).trim(),
        dados: dados || {},
        valor: valor !== null && valor !== undefined ? Number(valor) : null,
        status: 'pendente',
        criado_em: dt.toISOString(),
        decidido_por: null,
        decidido_em: null,
        motivo_recusa: ''
    };
}

export function transitionDraftStatus(draft, nextStatus, user, motivoRecusa = '', now = new Date()) {
    if (!['confirmado', 'recusado'].includes(nextStatus)) {
        throw new Error('Status inválido para rascunho.');
    }
    const dt = now instanceof Date ? now : new Date(now);
    return {
        ...draft,
        status: nextStatus,
        decidido_por: user?.displayName || user?.email || 'Sócio',
        decidido_email: user?.email || '',
        decidido_em: dt.toISOString(),
        motivo_recusa: nextStatus === 'recusado' ? String(motivoRecusa || '').trim() : ''
    };
}

/**
 * Cria registro de arquivamento ou adiamento com motivo e autor (sem alterar dado de origem).
 */
export function buildArchiveEntry({
    key,
    titulo,
    modulo,
    isGroup = false,
    motivo = '',
    user = null,
    adiarAteIso = null,
    now = new Date()
}) {
    const motivoTrim = String(motivo || '').trim();
    if (!motivoTrim) {
        throw new Error('Informe o motivo/justificativa para arquivar ou adiar.');
    }
    const dt = now instanceof Date ? now : new Date(now);
    return {
        key: String(key),
        titulo: String(titulo || key),
        modulo: String(modulo || 'Geral'),
        isGroup: Boolean(isGroup),
        motivo: motivoTrim,
        arquivado_por: user?.displayName || user?.email || 'Sócio',
        arquivado_email: user?.email || '',
        arquivado_em: dt.toISOString(),
        adiar_ate: adiarAteIso || null,
        ativo: true
    };
}

export function isArchiveEffective(entry, referenceDate = new Date()) {
    if (!entry || entry.ativo === false) return false;
    if (entry.adiar_ate) {
        const refIso = toIsoDate(referenceDate);
        return Boolean(refIso && refIso < entry.adiar_ate);
    }
    return true;
}

/**
 * Detecta possíveis clientes duplicados (telefone igual ou nome muito parecido)
 * para exibição como 1 grupo no Saneamento.
 */
export function detectPotentialDuplicateCustomers(clientes = []) {
    return findSuggestedDuplicateCustomerPairs(clientes).map(pair => ({
        id: pair.id,
        titulo: pair.titulo,
        detalhe: pair.reasonLabel
    }));
}

/**
 * Constrói a Caixa de Pendências Acionável (somente críticas + atenção >= data de corte)
 * separada do Saneamento Histórico Agrupado (1 card por grupo com contagem e ação em lote).
 * Sem falsos positivos: ignora amostra do Banco, animais baixados/vendidos, data_desconhecida e arquivados.
 */
export function buildUnifiedInbox({
    leite = [],
    despesas = [],
    animaisAtivos = [],
    animaisBaixados = [],
    vendasOvos = [],
    clientesOvos = [],
    extratosBancarios = [],
    rascunhos = [],
    divergencias = [],
    archivedMap = {},
    cutoffDateIso = null,
    year = new Date().getFullYear(),
    month = new Date().getMonth(),
    referenceDate = new Date()
}) {
    const refDt = referenceDate instanceof Date
        ? referenceDate
        : (parseFlexibleDate(referenceDate) || new Date());
    const targetMonthKey = getMonthKey(year, month);
    const cutoffIso = cutoffDateIso || getDefaultCutoffIso(year, month);

    const isArchived = (key) => isArchiveEffective(archivedMap?.[key], refDt);

    const rawActionable = [];
    const groupBuckets = {
        SAN_DATA_ND: {
            id: 'SAN_DATA_ND',
            tipo: 'SAN_DATA_ND',
            modulo: 'Rebanho',
            severidade: SEVERITY.SANEAMENTO,
            donoSugerido: 'Campo / Rebanho',
            acaoUrl: 'registro_animais.html',
            acaoLabel: 'Abrir Saneamento do Rebanho',
            items: [],
            totalValor: null
        },
        SAN_OVER_450: {
            id: 'SAN_OVER_450',
            tipo: 'SAN_OVER_450',
            modulo: 'Rebanho',
            severidade: SEVERITY.SANEAMENTO,
            donoSugerido: 'Campo / Rebanho',
            acaoUrl: 'registro_animais.html',
            acaoLabel: 'Revisar no Rebanho',
            items: [],
            totalValor: null
        },
        SAN_SEXO_ANTIGO: {
            id: 'SAN_SEXO_ANTIGO',
            tipo: 'SAN_SEXO_ANTIGO',
            modulo: 'Rebanho',
            severidade: SEVERITY.SANEAMENTO,
            donoSugerido: 'Campo / Rebanho',
            acaoUrl: 'registro_animais.html',
            acaoLabel: 'Classificar Sexo',
            items: [],
            totalValor: null
        },
        SAN_BAIXA_SEM_DATA: {
            id: 'SAN_BAIXA_SEM_DATA',
            tipo: 'SAN_BAIXA_SEM_DATA',
            modulo: 'Rebanho',
            severidade: SEVERITY.SANEAMENTO,
            donoSugerido: 'Campo / Rebanho',
            acaoUrl: 'registro_animais.html',
            acaoLabel: 'Revisar Baixas no Rebanho',
            items: [],
            totalValor: null
        },
        SAN_VENDA_SEM_VALOR: {
            id: 'SAN_VENDA_SEM_VALOR',
            tipo: 'SAN_VENDA_SEM_VALOR',
            modulo: 'Rebanho',
            severidade: SEVERITY.SANEAMENTO,
            donoSugerido: 'Campo / Rebanho',
            acaoUrl: 'registro_animais.html',
            acaoLabel: 'Revisar Vendas no Rebanho',
            items: [],
            totalValor: null
        },
        SAN_FIADOS_ANTIGOS: {
            id: 'SAN_FIADOS_ANTIGOS',
            tipo: 'SAN_FIADOS_ANTIGOS',
            modulo: 'Ovos',
            severidade: SEVERITY.SANEAMENTO,
            donoSugerido: 'Granja / Ovos',
            acaoUrl: 'venda_ovos.html',
            acaoLabel: 'Ver Fiados Antigos',
            items: [],
            totalValor: 0
        },
        SAN_CLIENTES_DUPLICADOS: {
            id: 'SAN_CLIENTES_DUPLICADOS',
            tipo: 'SAN_CLIENTES_DUPLICADOS',
            modulo: 'Ovos',
            severidade: SEVERITY.SANEAMENTO,
            donoSugerido: 'Granja / Ovos',
            acaoUrl: 'venda_ovos.html',
            acaoLabel: 'Mesclar Duplicados',
            items: [],
            totalValor: null
        }
    };

    // 0. Garantia explícita: amostra de teste do Banco (out-nov/2025) NUNCA gera pendência
    void filterValidBankPending(extratosBancarios);

    // 1. Dias de leite faltantes no mês (>= corte) -> CRÍTICA
    const missingMilk = findMissingMilkDays(leite, year, month, refDt);
    missingMilk.missingDates.forEach(dateIso => {
        if (dateIso < cutoffIso) return;
        const id = `leite_missing_${dateIso}`;
        if (isArchived(id)) return;
        rawActionable.push({
            id,
            tipo: 'LEITE_FALTANTE',
            modulo: 'Leite',
            severidade: SEVERITY.CRITICA,
            titulo: `Leite de ${formatDayMonthBR(dateIso)} não lançado`,
            detalhe: 'Dia sem produção registrada e sem marcação de "Sem ordenha".',
            desdeQuando: formatDateBR(dateIso),
            dateIso,
            monthKey: dateIso.slice(0, 7),
            idadeDias: diffDaysFromRef(dateIso, refDt),
            valor: null,
            donoSugerido: 'Operacional / Leite',
            acaoUrl: 'leite_colaborativo.html',
            acaoLabel: 'Lançar leite',
            isDraft: false,
            criticaFechamento: true
        });
    });

    // 2. Despesas: A Pagar vencida (CRÍTICA) e Sem Comprovante no mês (ATENÇÃO), apenas >= corte
    despesas.forEach(d => {
        const dIso = d.dateIso || toIsoDate(d.DataObj || d.Data);
        if (!dIso) return;
        const vencIso = d.VencimentoIso || dIso;

        if (d.StatusPagamento === 'A PAGAR' && d.isVencida && vencIso >= cutoffIso) {
            const id = `desp_vencida_${d.docId}`;
            if (isArchived(id)) return;
            rawActionable.push({
                id,
                tipo: 'DESPESA_VENCIDA',
                modulo: 'Despesas',
                severidade: SEVERITY.CRITICA,
                titulo: `Despesa vencida: ${d.Descrição || 'Sem descrição'}`,
                detalhe: `Vencimento em ${d.VencimentoBr || formatDateBR(vencIso)} • Status A PAGAR`,
                desdeQuando: d.VencimentoBr || formatDateBR(vencIso),
                dateIso: vencIso,
                monthKey: vencIso.slice(0, 7),
                idadeDias: diffDaysFromRef(vencIso, refDt),
                valor: Number(d.TotalNum || 0),
                donoSugerido: 'Sócios / Financeiro',
                acaoUrl: `despesas.html?ano=${year}&mes=${month}#despesas`,
                acaoLabel: 'Quitar / Ver',
                isDraft: false,
                criticaFechamento: true
            });
        } else if (dIso >= cutoffIso && dIso.startsWith(targetMonthKey) && !d.ComprovanteUrl && Number(d.TotalNum || 0) > 0) {
            const id = `desp_sem_nota_${d.docId}`;
            if (isArchived(id)) return;
            rawActionable.push({
                id,
                tipo: 'DESPESA_SEM_COMPROVANTE',
                modulo: 'Despesas',
                severidade: SEVERITY.ATENCAO,
                titulo: `Despesa sem comprovante: ${d.Descrição || 'Sem descrição'}`,
                detalhe: `${d.Categoria || 'Estrutura'} • Anexar foto da nota fiscal/recibo.`,
                desdeQuando: formatDateBR(dIso),
                dateIso: dIso,
                monthKey: dIso.slice(0, 7),
                idadeDias: diffDaysFromRef(dIso, refDt),
                valor: Number(d.TotalNum || 0),
                donoSugerido: d.Autor || 'Sócios / Financeiro',
                acaoUrl: `despesas.html?ano=${year}&mes=${month}#despesas`,
                acaoLabel: 'Anexar nota',
                isDraft: false,
                criticaFechamento: false
            });
        }
    });

    // 3. Rebanho: fonte única de verdade compartilhada com a aba Saneamento de registro_animais.html
    //    - Sexo "A CONFIRMAR" de nascimento recente (>= corte) -> ATENÇÃO individual
    //    - Demais grupos (Data N/D, >450d, sexo antigo, baixas sem data, vendas sem valor) -> SANEAMENTO AGRUPADO
    const unifiedHerd = buildUnifiedHerdSanitation({
        ativos: animaisAtivos,
        baixados: animaisBaixados,
        archivedMap,
        cutoffDateIso: cutoffIso,
        referenceDate: refDt
    });

    unifiedHerd.recentActionableSex.forEach(issue => {
        rawActionable.push({
            id: issue.archiveKey,
            tipo: 'REBANHO_SEXO_PENDENTE',
            modulo: 'Rebanho',
            severidade: SEVERITY.ATENCAO,
            titulo: `Bezerro ${issue.id}: sexo a confirmar`,
            detalhe: `Nascido em ${formatDateBR(issue.nascIso)} • Definir Fêmea ou Macho.`,
            desdeQuando: formatDateBR(issue.nascIso),
            dateIso: issue.nascIso,
            monthKey: issue.nascIso.slice(0, 7),
            idadeDias: diffDaysFromRef(issue.nascIso, refDt),
            valor: null,
            donoSugerido: 'Campo / Rebanho',
            acaoUrl: 'registro_animais.html',
            acaoLabel: 'Confirmar sexo',
            isDraft: false,
            criticaFechamento: false
        });
    });

    unifiedHerd.activeGroups.forEach(g => {
        if (groupBuckets[g.id]) {
            groupBuckets[g.id].items.push(...g.items.map(it => ({
                id: it.id,
                titulo: it.titulo,
                detalhe: it.detalhe
            })));
        }
    });

    // 4. Ovos fiados em aberto: recentes (>= corte) -> ATENÇÃO; antigos (< corte) -> SANEAMENTO AGRUPADO
    const fiados = buildOpenReceivablesList(vendasOvos, refDt);
    fiados.items.forEach(f => {
        const vendaRaw = vendasOvos.find(v => v.id === f.id);
        const fIso = toIsoDate(vendaRaw?.data_entrega || vendaRaw?.created_at);
        const lado = f.responsavel === 'WILKSON_JOSY'
            ? 'Wilkson e Josy'
            : (f.responsavel === 'NORMA_JARDEILSON' ? 'Norma e Jardeilson' : 'Granja / Ovos');

        if (!fIso || fIso >= cutoffIso) {
            const id = `ovos_fiado_${f.id}`;
            if (isArchived(id)) return;
            rawActionable.push({
                id,
                tipo: 'OVOS_FIADO',
                modulo: 'Ovos',
                severidade: SEVERITY.ATENCAO,
                titulo: `Fiado em aberto: ${f.cliente}`,
                detalhe: `Entrega ${f.dataEntrega} • ${f.idadeDias} dia(s) em aberto`,
                desdeQuando: f.dataEntrega,
                dateIso: fIso,
                monthKey: fIso ? fIso.slice(0, 7) : targetMonthKey,
                idadeDias: f.idadeDias,
                valor: f.valor,
                donoSugerido: lado,
                acaoUrl: 'venda_ovos.html',
                acaoLabel: 'Cobrar / Quitar',
                isDraft: false,
                criticaFechamento: false
            });
        } else {
            groupBuckets.SAN_FIADOS_ANTIGOS.items.push({
                id: f.id,
                titulo: `${f.cliente} (${formatCurrencyBRL(f.valor)})`,
                detalhe: `Entrega ${f.dataEntrega} • ${f.idadeDias}d • ${lado}`
            });
            groupBuckets.SAN_FIADOS_ANTIGOS.totalValor = Number((groupBuckets.SAN_FIADOS_ANTIGOS.totalValor + f.valor).toFixed(2));
        }
    });

    // 4b. Possíveis clientes duplicados -> SANEAMENTO AGRUPADO
    const dupClientes = detectPotentialDuplicateCustomers(clientesOvos);
    if (dupClientes.length > 0) {
        groupBuckets.SAN_CLIENTES_DUPLICADOS.items.push(...dupClientes);
    }

    // 5. Divergências Dashboard x Módulo -> CRÍTICA
    (divergencias || []).forEach((div, idx) => {
        const id = `divergencia_${idx}_${div.modulo || 'fin'}`;
        if (isArchived(id)) return;
        rawActionable.push({
            id,
            tipo: 'DIVERGENCIA_MODULO',
            modulo: 'Financeiro',
            severidade: SEVERITY.CRITICA,
            titulo: div.titulo || 'Divergência entre Dashboard e Módulo',
            detalhe: div.detalhe || 'Totais não batem entre o resumo e o módulo de origem.',
            desdeQuando: formatDateBR(refDt),
            dateIso: toIsoDate(refDt),
            monthKey: targetMonthKey,
            idadeDias: 0,
            valor: div.diferenca ?? null,
            donoSugerido: 'Sócios (Admin)',
            acaoUrl: div.acaoUrl || 'financeiro.html',
            acaoLabel: 'Auditar',
            isDraft: false,
            criticaFechamento: true
        });
    });

    // 6. Rascunhos externos pendentes (WhatsApp / Muse) -> CRÍTICA
    (rascunhos || []).filter(r => r.status === 'pendente').forEach(r => {
        const id = `draft_${r.id}`;
        if (isArchived(id)) return;
        const rIso = String(r.criado_em || '').slice(0, 10);
        rawActionable.push({
            id,
            draftId: r.id,
            draft: r,
            tipo: 'RASCUNHO_EXTERNO',
            modulo: 'Captura Externa',
            severidade: SEVERITY.CRITICA,
            titulo: `[${r.origem}] ${r.resumo}`,
            detalhe: `Enviado por ${r.autor} • Tipo: ${r.tipo}`,
            desdeQuando: formatDateBR(r.criado_em),
            dateIso: rIso,
            monthKey: rIso ? rIso.slice(0, 7) : targetMonthKey,
            idadeDias: diffDaysFromRef(r.criado_em, refDt),
            valor: r.valor ?? null,
            donoSugerido: r.autor || 'Sócios',
            acaoUrl: null,
            acaoLabel: 'Confirmar 1 toque',
            isDraft: true,
            criticaFechamento: true
        });
    });

    // Ordenação: severidade (critica -> atencao) e depois idade decrescente
    const actionableItems = rawActionable.sort(
        (a, b) => (SEVERITY_RANK[b.severidade] - SEVERITY_RANK[a.severidade]) || (b.idadeDias - a.idadeDias)
    );

    // Montar grupos de saneamento não-vazios e não-arquivados
    const groupTitles = {
        SAN_DATA_ND: (n) => `${n} ${n === 1 ? 'vaca sem data de referência' : 'vacas sem data de referência'} (N/D)`,
        SAN_OVER_450: (n) => `${n} ${n === 1 ? 'lactação/seca acima de 450 dias' : 'lactações/secas acima de 450 dias'}`,
        SAN_SEXO_ANTIGO: (n) => `${n} ${n === 1 ? 'animal sem sexo classificado' : 'animais sem sexo classificado'}`,
        SAN_BAIXA_SEM_DATA: (n) => `${n} ${n === 1 ? 'baixa sem data registrada' : 'baixas sem data registrada'}`,
        SAN_VENDA_SEM_VALOR: (n) => `${n} ${n === 1 ? 'venda antiga sem valor estruturado' : 'vendas antigas sem valor estruturado'}`,
        SAN_FIADOS_ANTIGOS: (n) => `${n} ${n === 1 ? 'fiado antigo' : 'fiados antigos'} (antes de ${formatDateBR(cutoffIso)})`,
        SAN_CLIENTES_DUPLICADOS: (n) => `${n} ${n === 1 ? 'possível cliente duplicado' : 'possíveis clientes duplicados'}`
    };

    const sanitationGroups = Object.values(groupBuckets)
        .filter(g => g.items.length > 0 && !isArchived(g.id))
        .map(g => ({
            ...g,
            count: g.items.length,
            titulo: groupTitles[g.id](g.items.length),
            criticaFechamento: false
        }));

    const criticaCount = actionableItems.filter(i => i.severidade === SEVERITY.CRITICA).length;
    const atencaoCount = actionableItems.filter(i => i.severidade === SEVERITY.ATENCAO).length;
    const saneamentoTotalItems = sanitationGroups.reduce((s, g) => s + g.count, 0);

    const archivedEntries = Object.values(archivedMap || {}).filter(e => isArchiveEffective(e, refDt));

    return {
        cutoffDateIso: cutoffIso,
        actionableItems,
        sanitationGroups,
        archivedEntries,
        counts: {
            totalActionable: actionableItems.length,
            critica: criticaCount,
            atencao: atencaoCount,
            saneamentoGroups: sanitationGroups.length,
            saneamentoTotalItems,
            archived: archivedEntries.length
        }
    };
}

/**
 * Gera o relatório mensal automático para os quatro sócios.
 */
export function buildMonthlyInboxReport({
    pendenciasAbertas = [],
    sanitationGroups = [],
    rascunhos = [],
    eventosResolvidos = [],
    year,
    month
}) {
    const monthKey = getMonthKey(year, month);
    const periodLabel = `${MONTH_NAMES_PT[Number(month)]}/${Number(year)}`;

    const abertasNoMes = pendenciasAbertas.filter(p => !p.dateIso || p.dateIso.startsWith(monthKey));
    const envelhecidas = pendenciasAbertas.filter(p => (p.idadeDias || 0) > AGING_THRESHOLD_DAYS);

    const rascunhosFechados = (rascunhos || [])
        .filter(r => r.status !== 'pendente' && String(r.decidido_em || '').startsWith(monthKey))
        .map(r => ({
            id: r.id,
            modulo: 'Captura Externa',
            titulo: `[${r.origem}] ${r.resumo}`,
            status: r.status,
            resolvidoPor: r.decidido_por || 'Sócio',
            resolvidoEm: formatDateBR(r.decidido_em)
        }));

    const outrosFechados = (eventosResolvidos || [])
        .filter(e => String(e.resolvido_em || e.data || '').startsWith(monthKey));

    const fechadasNoMes = [...rascunhosFechados, ...outrosFechados];

    const porModulo = {};
    pendenciasAbertas.forEach(p => {
        porModulo[p.modulo] = (porModulo[p.modulo] || 0) + 1;
    });

    return {
        monthKey,
        periodLabel,
        totalAbertas: pendenciasAbertas.length,
        abertasNoMes,
        fechadasNoMes,
        envelhecidas,
        sanitationGroups,
        porModulo
    };
}

export function exportMonthlyReportText(report) {
    const lines = [
        `RELATÓRIO MENSAL DE PENDÊNCIAS — FAZENDA WM DE JESUS (${report.periodLabel})`,
        `================================================================`,
        `Pendências acionáveis (Críticas + Atenção): ${report.totalAbertas}`,
        `Abertas neste mês: ${report.abertasNoMes.length}`,
        `Fechadas/resolvidas no mês: ${report.fechadasNoMes.length}`,
        `Envelhecidas (> ${AGING_THRESHOLD_DAYS} dias): ${report.envelhecidas.length}`,
        `Grupos de saneamento histórico (não travam fechamento): ${(report.sanitationGroups || []).length}`,
        '',
        '--- POR MÓDULO (ACIONÁVEIS) ---',
        ...(Object.keys(report.porModulo).length === 0
            ? ['Nenhuma pendência acionável aberta.']
            : Object.entries(report.porModulo).map(([m, q]) => `• ${m}: ${q}`)),
        '',
        '--- PENDÊNCIAS ENVELHECIDAS ---',
        ...(report.envelhecidas.length === 0
            ? ['Nenhuma pendência envelhecida.']
            : report.envelhecidas.map(p => `• [${p.modulo}] ${p.titulo} (${p.idadeDias}d • Dono: ${p.donoSugerido}${p.valor ? ' • ' + formatCurrencyBRL(p.valor) : ''})`))
    ];
    return lines.join('\n');
}

/**
 * Fechamento mensal só é travado por pendência CRÍTICA do próprio mês (+ divergências).
 * Saneamento histórico agrupado NUNCA trava o fechamento do mês.
 */
export function evaluateMonthClosing({ year, month, actionableItems = null, pendencias = [], divergencias = [] }) {
    const monthKey = getMonthKey(year, month);
    const list = actionableItems !== null ? actionableItems : pendencias;

    const criticasDoMes = (list || []).filter(p => {
        const isCritica = p.severidade ? p.severidade === SEVERITY.CRITICA : Boolean(p.criticaFechamento);
        if (!isCritica) return false;
        if (p.monthKey && p.monthKey !== monthKey) return false;
        if (p.dateIso && !p.dateIso.startsWith(monthKey)) return false;
        return true;
    });

    const totalBloqueios = criticasDoMes.length + (divergencias || []).length;

    return {
        monthKey,
        canCloseCleanly: totalBloqueios === 0,
        requiresJustification: totalBloqueios > 0,
        blockingItems: criticasDoMes,
        blockingCount: totalBloqueios
    };
}

export function buildCloseMonthPayload({
    year,
    month,
    user,
    justificativa = '',
    evaluation,
    resumoSnapshot = {},
    now = new Date()
}) {
    const dt = now instanceof Date ? now : new Date(now);
    const justTrim = String(justificativa || '').trim();
    if (evaluation?.requiresJustification && !justTrim) {
        throw new Error('Existem divergências ou pendências críticas abertas no mês. Informe uma justificativa por escrito para fechar.');
    }

    const monthKey = getMonthKey(year, month);
    return {
        monthKey,
        year: Number(year),
        month: Number(month),
        status: 'FECHADO',
        fechado_por: user?.displayName || user?.email || 'Sócio',
        fechado_email: user?.email || '',
        fechado_em: dt.toISOString(),
        justificativa: justTrim,
        pendencias_justificadas: evaluation?.blockingCount || 0,
        resumo_snapshot: resumoSnapshot
    };
}

export function buildReopenMonthPayload(existingClosing, { user, motivo = '', now = new Date() }) {
    const motivoTrim = String(motivo || '').trim();
    if (!motivoTrim) {
        throw new Error('Informe o motivo da reabertura do mês para o registro de auditoria.');
    }
    const dt = now instanceof Date ? now : new Date(now);
    const histAnterior = Array.isArray(existingClosing?.historico_reaberturas) ? existingClosing.historico_reaberturas : [];

    return {
        ...existingClosing,
        status: 'ABERTO',
        ultima_reabertura_por: user?.displayName || user?.email || 'Sócio',
        ultima_reabertura_em: dt.toISOString(),
        ultima_reabertura_motivo: motivoTrim,
        historico_reaberturas: [
            ...histAnterior,
            {
                quem: user?.displayName || user?.email || 'Sócio',
                email: user?.email || '',
                quando: dt.toISOString(),
                motivo: motivoTrim
            }
        ]
    };
}

export function isDateInClosedMonth(dateValue, closingsMap = {}) {
    const key = getMonthKeyFromDate(dateValue);
    if (!key || !closingsMap) return false;
    const closing = closingsMap[key];
    return Boolean(closing && closing.status === 'FECHADO');
}
