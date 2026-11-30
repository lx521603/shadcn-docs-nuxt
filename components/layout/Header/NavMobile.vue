<template>
  <ClientOnly>
    <div>
      <LayoutHeaderNavMobileItem
        v-for="(item, i) in nav"
        :key="i"
        :item="item"
        :index="i"
      />
    </div>
  </ClientOnly>
</template>

<script setup lang="ts">
const { nav } = useConfig().value.header;
</script>