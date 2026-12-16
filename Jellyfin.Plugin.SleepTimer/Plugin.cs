using Jellyfin.Plugin.SleepTimer.Configuration;
using Jellyfin.Plugin.SleepTimer.Services;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.SleepTimer;

/// <summary>
/// The main plugin.
/// </summary>
public sealed class Plugin : BasePlugin<PluginConfiguration>, IHasWebPages
{
    private readonly IApplicationPaths _applicationPaths;
    private readonly ILogger<Plugin> _logger;

    /// <summary>
    /// Initializes a new instance of the <see cref="Plugin"/> class.
    /// </summary>
    /// <param name="applicationPaths">Instance of the <see cref="IApplicationPaths"/> interface.</param>
    /// <param name="xmlSerializer">Instance of the <see cref="IXmlSerializer"/> interface.</param>
    /// <param name="logger">Plugin logger.</param>
    public Plugin(
        IApplicationPaths applicationPaths,
        IXmlSerializer xmlSerializer,
        ILogger<Plugin> logger)
        : base(applicationPaths, xmlSerializer)
    {
        _applicationPaths = applicationPaths;
        _logger = logger;
        Instance = this;
        MigrateConfigurationIfNeeded();
    }

    private void MigrateConfigurationIfNeeded()
    {
        const int CurrentConfigurationVersion = 2;
        if (Configuration.ConfigurationVersion >= CurrentConfigurationVersion)
        {
            return;
        }

        var normalizedPresets = string.Join(
            ',',
            (Configuration.PresetMinutes ?? string.Empty)
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries));

        if (string.IsNullOrEmpty(normalizedPresets) ||
            string.Equals(normalizedPresets, "15,30,45,60,90,120", StringComparison.Ordinal))
        {
            Configuration.PresetMinutes = "15,30,60";
        }

        Configuration.ConfigurationVersion = CurrentConfigurationVersion;
        SaveConfiguration();
    }

    /// <inheritdoc />
    public override string Name => "Sleep Timer";

    /// <inheritdoc />
    public override Guid Id => Guid.Parse("22cf1cd3-eefa-4126-8368-6b79872d2632");

    /// <summary>
    /// Gets the current plugin instance.
    /// </summary>
    public static Plugin? Instance { get; private set; }

    /// <inheritdoc />
    public IEnumerable<PluginPageInfo> GetPages()
    {
        return
        [
            new PluginPageInfo
            {
                Name = "SleepTimer",
                DisplayName = Name,
                EmbeddedResourcePath = $"{GetType().Namespace}.Configuration.configPage.html"
            }
        ];
    }

    /// <inheritdoc />
    public override void OnUninstalling()
    {
        WebInjectionService.UnregisterFromJavaScriptInjector(_logger);
        WebInjectionService.RemoveFallbackInjection(_applicationPaths.WebPath, _logger);
        base.OnUninstalling();
    }
}
