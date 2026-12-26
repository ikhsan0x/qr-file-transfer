<script lang="ts">
  import Glyph from './components/Glyph.svelte';
  import Receive from './components/Receive.svelte';
  import Send from './components/Send.svelte';
  import { i18n } from './lib/i18n.svelte.ts';

  type Route = 'home' | 'send' | 'receive';

  const readRoute = (): Route => {
    const hash = location.hash.slice(1);
    return hash === 'send' || hash === 'receive' ? hash : 'home';
  };

  let route = $state(readRoute());
  let heading = $state<HTMLElement>();
  const t = $derived(i18n.t);

  $effect(() => {
    document.documentElement.lang = i18n.language;
    document.title = route === 'home' ? t.title : `${route === 'send' ? t.send : t.receive} | ${t.title}`;
  });

  function follow() {
    route = readRoute();
    // Screen readers and keyboards start again at the top of the new page.
    heading?.focus();
    scrollTo(0, 0);
  }
</script>

<svelte:window onhashchange={follow} />

<div class="page">
  <header>
    {#if route === 'home'}
      <span></span>
    {:else}
      <a class="back" href="#home">{t.back}</a>
    {/if}
    <button class="plain" onclick={() => i18n.toggle()} lang={i18n.language === 'id' ? 'en' : 'id'}>
      {t.language}
    </button>
  </header>

  <main bind:this={heading} tabindex="-1">
    {#if route === 'send'}
      <Send />
    {:else if route === 'receive'}
      <Receive />
    {:else}
      <div class="home">
        <div class="intro">
          <h1>{t.title}</h1>
          <p>{t.tagline}</p>
        </div>
        <nav>
          <a class="choice send" href="#send">
            <Glyph name="up" />
            <strong>{t.send}</strong>
            <span>{t.sendHint}</span>
          </a>
          <a class="choice" href="#receive">
            <Glyph name="down" />
            <strong>{t.receive}</strong>
            <span>{t.receiveHint}</span>
          </a>
        </nav>
        <p class="soft notes">{t.privacy} {t.offline}</p>
      </div>
    {/if}
  </main>
</div>

<style>
  .page {
    display: grid;
    grid-template-rows: auto 1fr;
    width: 100%;
    max-width: 1080px;
    margin: 0 auto;
    padding: var(--m) max(calc(var(--m) * 2.5), env(safe-area-inset-left)) calc(var(--m) * 4);
  }

  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    min-height: 56px;
  }

  .back {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    color: inherit;
    font-weight: 650;
    text-underline-offset: 4px;
  }

  main {
    display: grid;
    min-width: 0;
  }

  main:focus {
    outline: none;
  }

  .home {
    display: grid;
    align-content: center;
    gap: calc(var(--m) * 5);
  }

  .intro {
    display: grid;
    gap: calc(var(--m) * 2);
    max-width: 34rem;
  }

  h1 {
    font-size: clamp(2.5rem, 8vw, 4.75rem);
  }

  .intro p {
    font-size: 1.125rem;
  }

  nav {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
    gap: calc(var(--m) * 2);
  }

  .choice {
    display: grid;
    justify-items: start;
    align-content: start;
    gap: var(--m);
    padding: calc(var(--m) * 3);
    border: 2px solid var(--ink);
    color: inherit;
    text-decoration: none;
  }

  .choice strong {
    margin-top: calc(var(--m) * 3);
    font-size: 1.75rem;
    font-stretch: 118%;
    line-height: 1.1;
  }

  .choice.send {
    background: var(--signal);
    border-color: var(--signal);
    color: var(--on-signal);
  }

  .choice:hover strong {
    text-decoration: underline;
    text-decoration-thickness: 3px;
    text-underline-offset: 6px;
  }

  .notes {
    max-width: 44rem;
  }
</style>
