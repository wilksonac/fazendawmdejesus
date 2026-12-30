/**
 * Base transversal do Cockpit Agro — Fazenda WM de Jesus
 * Papéis de acesso, auditoria automática (quem/quando/antes/depois),
 * lixeira reversível (30 dias), avaliação de Checklist e paginação.
 */

import { parseFlexibleDate, formatDateBR } from './finance-utils.js';

export const ROLES = {
    DONO: 'dono',
    OPERACIONAL: 'operacional',
    LEITURA: 'leitura'
};

export const ROLE_LABELS = {
    [ROLES.DONO]: 'Dono / Sócio',
    [ROLES.OPERACIONAL]: 'Operacional',
    [ROLES.LEITURA]: 'Somente Leitura'
};

export const APP_VERSION = 'v2026.12.30-m9';
export const APP_BUILD_LABEL = `Cockpit Agro • ${APP_VERSION}`;

export function formatRoleLabel(role) {
    return ROLE_LABELS[role] || 'Sem perfil';
}

export function mountAppVersionFooter(container = null) {
    if (typeof document === 'undefined') return;
    if (document.getElementById('app-build-version-footer')) return;
    const footer = document.createElement('div');
    footer.id = 'app-build-version-footer';
    footer.className = 'text-center text-[10px] text-stone-400 font-mono py-3 pb-24 sm:pb-6 select-all';
    footer.innerText = APP_BUILD_LABEL;
    (container || document.body).appendChild(footer);
}

export function renderLoadingMarkup(text = 'Carregando…') {
    return `<span class="inline-flex items-center gap-1.5 text-stone-400 font-semibold text-xs animate-pulse"><i class="fas fa-circle-notch fa-spin text-emerald-700"></i> ${text}</span>`;
}

export function renderSyncErrorBanner(containerId, message, retryFnName = 'location.reload') {
    if (typeof document === 'undefined') return;
    const el = document.getElementById(containerId);
    if (!el) return;
    el.innerHTML = `
        <div class="bg-rose-50 border border-rose-200 rounded-xl p-3 flex items-center justify-between gap-2 text-xs text-rose-900">
            <span><i class="fas fa-triangle-exclamation text-rose-600 mr-1"></i> ${message || 'Erro ao sincronizar dados.'}</span>
            <button type="button" onclick="${retryFnName}()" class="px-2.5 py-1 bg-rose-600 text-white font-bold rounded-lg shrink-0 hover:bg-rose-700">Tentar novamente</button>
        </div>
    `;
    el.classList.remove('hidden');
}

export const TRASH_RETENTION_DAYS = 30;

const MODULE_ACCESS_MATRIX = {
    [ROLES.DONO]: ['dashboard', 'leite', 'rebanho', 'despesas', 'ovos', 'financeiro', 'checklist', 'lixeira', 'pendencias', 'fechamento'],
    [ROLES.OPERACIONAL]: ['dashboard', 'leite', 'rebanho', 'checklist', 'pendencias'],
    [ROLES.LEITURA]: ['dashboard', 'leite', 'rebanho', 'ovos', 'checklist', 'pendencias']
};

export function normalizeEmail(email = '') {
    return String(email || '').toLowerCase().trim();
}

export function resolveUserRole(user, rolesMap = {}) {
    if (!user || user.isAnonymous) return null;
    const email = normalizeEmail(user.email);
    if (!email) return null;

    if (rolesMap && typeof rolesMap === 'object') {
        const mapped = rolesMap[email];
        if (mapped && Object.values(ROLES).includes(mapped)) {
            return mapped;
        }
    }
    // Sócios autenticados via Google no projeto têm perfil dono por padrão até restrição explícita no config_roles
    return ROLES.DONO;
}

export function canAccessModule(role, moduleKey) {
    if (!role) return false;
    const allowed = MODULE_ACCESS_MATRIX[role] || [];
    return allowed.includes(moduleKey);
}

export function canWrite(role) {
    return role === ROLES.DONO || role === ROLES.OPERACIONAL;
}

/**
 * Carrega o mapa de papéis (`artifacts/{appId}/public/config_roles`) e resolve o papel do usuário.
 */
export async function fetchUserRole(db, appId, user, { doc, getDoc }) {
    if (!user || user.isAnonymous) return null;
    try {
        const snap = await getDoc(doc(db, `artifacts/${appId}/public/config_roles`));
        const rolesMap = snap.exists() ? (snap.data().emails || snap.data()) : {};
        return resolveUserRole(user, rolesMap);
    } catch (e) {
        return resolveUserRole(user, {});
    }
}

/**
 * Aplica bloqueio visual de módulo restrito (ex.: perfil operacional tentando abrir financeiro.html ou despesas.html por link direto).
 */
export function renderRoleBlockedOverlay(moduleName, role) {
    let overlay = document.getElementById('role-blocked-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'role-blocked-overlay';
        overlay.className = 'fixed inset-0 z-[120] bg-[#F7F6F2] flex items-center justify-center p-4';
        document.body.appendChild(overlay);
    }
    overlay.innerHTML = `
        <div class="agro-card max-w-sm w-full p-6 text-center space-y-4 shadow-xl border border-stone-200 bg-white rounded-2xl">
            <div class="w-14 h-14 rounded-2xl bg-rose-100 text-rose-700 flex items-center justify-center text-2xl mx-auto">
                <i class="fas fa-shield-halved"></i>
            </div>
            <div>
                <h2 class="text-base font-extrabold text-stone-900">Acesso Restrito (${moduleName})</h2>
                <p class="text-xs text-stone-600 mt-1">Seu perfil atual (<strong>${role || 'sem login'}</strong>) não tem permissão para visualizar este módulo.</p>
            </div>
            <a href="index.html" class="block w-full py-3 bg-emerald-900 text-white font-extrabold text-xs rounded-xl">
                Voltar para o Início
            </a>
        </div>
    `;
    overlay.classList.remove('hidden');
}

/**
 * Gera carimbo de auditoria (quem, quando, ação, antes/depois).
 */
export function buildAuditStamp(user, action, before = null, after = null, now = new Date()) {
    const dt = now instanceof Date ? now : new Date(now);
    return {
        acao: String(action || 'UPDATE').toUpperCase(),
        autor_nome: user?.displayName || user?.email || 'Sistema',
        autor_email: user?.email || '',
        quando_iso: dt.toISOString(),
        quando_br: dt.toLocaleString('pt-BR'),
        antes: before,
        depois: after
    };
}

/**
 * Monta registro de lixeira reversível com retenção mínima de 30 dias.
 */
export function buildTrashEntry({ modulo, colecao, docId, resumo = '', dados = {}, user = null, now = new Date() }) {
    const dt = now instanceof Date ? now : new Date(now);
    const expires = new Date(dt.getTime() + TRASH_RETENTION_DAYS * 86400000);
    return {
        modulo,
        colecao,
        docId: String(docId),
        resumo: resumo || `${modulo} #${docId}`,
        dados,
        excluido_por: user?.displayName || user?.email || 'Usuário',
        excluido_email: user?.email || '',
        excluido_em: dt.toISOString(),
        expira_em: expires.toISOString(),
        restaurado: false,
        restaurado_por: null,
        restaurado_em: null
    };
}

export function isTrashRestorable(trashEntry, now = new Date()) {
    if (!trashEntry || trashEntry.restaurado) return false;
    const exp = parseFlexibleDate(trashEntry.expira_em);
    if (!exp) return true;
    return exp.getTime() >= (now instanceof Date ? now.getTime() : new Date(now).getTime());
}

export async function moveToTrash(db, appId, entryParams, { collection, addDoc }) {
    const entry = buildTrashEntry(entryParams);
    const ref = await addDoc(collection(db, `artifacts/${appId}/public/data/audit_trash`), entry);
    return { trashId: ref.id, ...entry };
}

export async function restoreFromTrash(db, appId, trashItem, user, { doc, setDoc, updateDoc }) {
    if (!isTrashRestorable(trashItem)) {
        throw new Error('Item da lixeira já foi restaurado ou expirou.');
    }
    const targetRef = doc(db, trashItem.colecao, trashItem.docId);
    await setDoc(targetRef, {
        ...trashItem.dados,
        restaurado_por: user?.displayName || user?.email || 'Usuário',
        restaurado_em: new Date().toISOString()
    }, { merge: true });

    await updateDoc(doc(db, `artifacts/${appId}/public/data/audit_trash`, trashItem.id), {
        restaurado: true,
        restaurado_por: user?.displayName || user?.email || 'Usuário',
        restaurado_em: new Date().toISOString()
    });
    return true;
}

/**
 * Avaliação de item do Checklist usando estoque mínimo próprio, unidade e validade.
 */
export function evaluateSupplyItem(raw = {}, referenceDate = new Date()) {
    const quantidade = Math.max(0, Number(raw.quantidade ?? 0) || 0);
    const hasCustomMin = raw.estoqueMinimo !== undefined && raw.estoqueMinimo !== null && raw.estoqueMinimo !== '';
    const estoqueMinimo = hasCustomMin ? Math.max(0, Number(raw.estoqueMinimo) || 0) : 2;
    const unidade = String(raw.unidade || 'unid').trim() || 'unid';
    const categoria = raw.categoria === 'variavel' ? 'variavel' : 'permanente';

    let status = 'ok';
    if (quantidade <= estoqueMinimo) {
        status = 'critico';
    } else if (quantidade <= Math.max(estoqueMinimo + 2, Math.ceil(estoqueMinimo * 1.5))) {
        status = 'alerta';
    }

    const validadeDt = parseFlexibleDate(raw.validade);
    let validadeStatus = 'none';
    let validadeDias = null;
    if (validadeDt) {
        const ref = parseFlexibleDate(referenceDate) || new Date();
        const refMid = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate(), 12, 0, 0);
        const valMid = new Date(validadeDt.getFullYear(), validadeDt.getMonth(), validadeDt.getDate(), 12, 0, 0);
        validadeDias = Math.floor((valMid - refMid) / 86400000);
        if (validadeDias < 0) validadeStatus = 'vencido';
        else if (validadeDias <= 30) validadeStatus = 'vencendo';
        else validadeStatus = 'ok';
    }

    return {
        ...raw,
        quantidade,
        estoqueMinimo,
        unidade,
        categoria,
        status,
        validadeBr: validadeDt ? formatDateBR(validadeDt) : '',
        validadeStatus,
        validadeDias
    };
}

/**
 * Resumo unificado do Checklist (permanentes + variáveis) — idêntico entre Checklist e Dashboard.
 */
export function summarizeSupplies(items = [], referenceDate = new Date()) {
    const evaluated = (items || []).map(i => evaluateSupplyItem(i, referenceDate));
    let total = evaluated.length;
    let permanentes = 0;
    let variaveis = 0;
    let criticos = 0;
    let alertas = 0;
    let ok = 0;
    let vencidos = 0;

    evaluated.forEach(item => {
        if (item.categoria === 'variavel') variaveis++;
        else permanentes++;

        if (item.status === 'critico') criticos++;
        else if (item.status === 'alerta') alertas++;
        else ok++;

        if (item.validadeStatus === 'vencido') vencidos++;
    });

    return {
        items: evaluated,
        total,
        permanentes,
        variaveis,
        criticos,
        alertas,
        ok,
        vencidos
    };
}

/**
 * Paginação incremental para listas longas (Despesas, Animais, Clientes).
 */
export function paginateItems(items = [], pageSize = 30, currentLimit = 30) {
    const total = (items || []).length;
    const limit = Math.max(pageSize, Number(currentLimit) || pageSize);
    const visible = (items || []).slice(0, limit);
    return {
        visible,
        total,
        showing: visible.length,
        hasMore: visible.length < total,
        nextLimit: limit + pageSize
    };
}
