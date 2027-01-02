<template>
    <Teleport to="body">
        <div class="modal-overlay active" role="dialog" aria-modal="true" aria-labelledby="xray-update-title"
            @keydown.esc.stop="$emit('close')">
            <div class="modal-content xray-update-modal">
                <div class="modal-header" id="xray-update-title">{{ $t('xrayUpdateTitle') }} {{ status.version }}</div>
                <p role="status">{{ $t(messageKeys[status.phase]) }}</p>
                <template v-if="isDownloading">
                    <progress :max="status.total || 1" :value="status.total ? status.downloaded : undefined"
                        :aria-label="$t('xrayUpdateDownloading')" />
                    <div class="download-details">
                        <span>{{ status.route }}</span>
                        <span>{{ formatSize(status.downloaded) }}<template v-if="status.total">
                            / {{ formatSize(status.total) }} · {{ Math.floor(status.downloaded / status.total * 100) }}%
                        </template></span>
                    </div>
                </template>
                <div class="modal-footer">
                    <button v-if="status.canSwitch" class="outline" @click="$emit('switch-route')">{{ $t('xrayUpdateSwitchRoute') }}</button>
                    <button v-if="status.phase === 'failed'" class="primary" @click="$emit('retry')">{{ $t('xrayUpdateRetry') }}</button>
                    <button class="outline" @click="$emit('close')">{{ $t(isPending ? 'xrayUpdateBackground' : 'btnClose') }}</button>
                </div>
            </div>
        </div>
    </Teleport>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({ status: { type: Object, required: true } });
defineEmits(['close', 'retry', 'switch-route']);

const messageKeys = {
    connecting: 'xrayUpdateConnecting',
    downloading: 'xrayUpdateDownloading',
    verifying: 'xrayUpdateVerifying',
    waiting: 'xrayUpdateWaiting',
    installing: 'xrayUpdateInstalling',
    complete: 'xrayUpdateComplete',
    failed: 'xrayUpdateFailed'
};
const isDownloading = computed(() => ['connecting', 'downloading'].includes(props.status.phase));
const isPending = computed(() => !['complete', 'failed'].includes(props.status.phase));
const formatSize = bytes => `${(bytes / 1048576).toFixed(1)} MiB`;
</script>

<style scoped>
.modal-overlay {
    z-index: 2050;
}

.xray-update-modal {
    width: min(440px, calc(100vw - 32px));
}

p {
    margin: 0 0 10px;
}

progress {
    width: 100%;
    accent-color: var(--accent);
}

.download-details {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 4px 12px;
    margin-top: 6px;
    color: var(--text-secondary);
    font-size: 12px;
}

.modal-footer {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
}
</style>
