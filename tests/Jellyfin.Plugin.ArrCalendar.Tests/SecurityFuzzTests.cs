using System.Globalization;
using System.Text;
using Jellyfin.Plugin.ArrCalendar.Arr;
using Jellyfin.Plugin.ArrCalendar.Security;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.ArrCalendar.Tests;

/// <summary>
/// Mutation fuzzing of what stands between a stranger and Sonarr and Radarr: artwork and the page
/// script are served without a login, and behind them the plugin holds both API keys.
/// </summary>
/// <remarks>
/// The unit tests check one example of each attack. A check that refuses those and accepts a
/// variation passes all of them. See <see cref="FuzzCampaign"/> for seeds and replay.
/// </remarks>
[Collection("PluginInstance")]
[Trait("Category", "Fuzz")]
public sealed class SecurityFuzzTests(ITestOutputHelper output)
{
    private static readonly string[] Sources = ["sonarr", "radarr", "Sonarr", "lidarr", "", "sonarr/", "0"];

    private static readonly string[] Types = ["poster", "fanart", "Poster", "banner", "", "../poster", "poster?"];

    private static readonly int?[] Sizes = [null, 250, 500, 180, 360, 0, -1, 251, int.MaxValue];

    public sealed record ImageCall(string Source, int Id, string Type, int? Size, string Signature);

    /// <summary>
    /// Artwork goes only to whoever has the signature the calendar gave out for that entry. Everyone
    /// else gets the same 404, and neither service hears of them.
    /// </summary>
    [Fact]
    public Task Only_a_signed_address_gets_artwork()
    {
        var rig = ArrCalendarControllerTests.Create(limiter: new ArrCalendarRateLimiter(60, 60, 1_000_000, 60, TimeSpan.FromMinutes(1)));
        (string Source, int Id, string Signature)[] signed =
        [
            ("sonarr", 2, rig.Signer.Sign(ArrKind.Sonarr, 2)), ("radarr", 2, rig.Signer.Sign(ArrKind.Radarr, 2)), ("sonarr", 21, rig.Signer.Sign(ArrKind.Sonarr, 21)),
        ];
        var signatures = signed.Select(entry => entry.Signature).ToArray();
        int[] ids = [2, 21, 0, -2, 1, 22, 212, int.MaxValue, int.MinValue];

        return new FuzzCampaign(output).Run(
            "image-address",
            (random, iteration) => new ImageCall(
                random.Next(2) > 0 ? "sonarr" : FuzzInputs.Pick(random, Sources),
                random.Next(2) > 0 ? 2 : FuzzInputs.Pick(random, ids),
                random.Next(2) > 0 ? "poster" : FuzzInputs.Pick(random, Types),
                FuzzInputs.Pick(random, Sizes),
                random.Next(2) > 0 ? FuzzInputs.Pick(random, signatures) : FuzzInputs.Text(random, iteration, signatures)),
            async call =>
            {
                rig.Client.Calls.Clear();
                var result = await rig.Controller.GetImage(call.Source, call.Id, call.Type, call.Size, call.Signature, CancellationToken.None).ConfigureAwait(false);

                var exists = (call.Type, call.Size) is ("poster", null or 250 or 500) or ("fanart", null or 180 or 360);
                if (exists && signed.Contains((call.Source, call.Id, call.Signature)))
                {
                    Assert.IsType<FileContentResult>(result);
                    return;
                }

                Assert.IsType<NotFoundResult>(result);
                Assert.Empty(rig.Client.Calls);
            });
    }

    /// <summary>The page script is the only file there is, however its name is written.</summary>
    [Fact]
    public Task Only_the_page_script_is_served()
    {
        const string Script = "arr-calendar.js";
        var rig = ArrCalendarControllerTests.Create();
        return new FuzzCampaign(output).Run(
            "client-file",
            (random, iteration) => (Name: FuzzInputs.Text(random, iteration, Script, "configPage.html", "Jellyfin.Plugin.ArrCalendar.Web.arr-calendar.js", "../Configuration/configPage.html"), Version: FuzzInputs.Text(random, iteration)),
            call =>
            {
                var result = rig.Controller.GetClientFile(call.Name, call.Version);
                if (call.Name == Script)
                {
                    Assert.IsType<FileStreamResult>(result).FileStream.Dispose();
                    return;
                }

                Assert.IsType<NotFoundResult>(result);
            });
    }

    /// <summary>Any two days are either answered or refused as malformed, and never more than two months at once.</summary>
    [Fact]
    public Task Any_range_is_answered_or_refused()
    {
        var rig = ArrCalendarControllerTests.Create(limiter: new ArrCalendarRateLimiter(1_000_000, 60, 60, 60, TimeSpan.FromMinutes(1)));
        string[] days = ["2026-11-01", "2026-12-05", "2026-02-29", "2024-02-29", "0001-01-01", "0001-01-02", "9999-12-30", "9999-12-31", "2026-13-01", "2026-1-1", "26-01-01", "2026-11-01T00:00:00Z", "２０２６-11-01"];
        return new FuzzCampaign(output).Run(
            "calendar-range",
            (random, iteration) =>
            {
                var start = FuzzInputs.Text(random, iteration, days);
                return (Start: start, End: random.Next(2) > 0 ? start : FuzzInputs.Pick(random, days));
            },
            async range =>
            {
                var result = await rig.Controller.GetCalendar(range.Start, range.End, CancellationToken.None).ConfigureAwait(false);
                if (result.Value is null)
                {
                    Assert.Equal(400, Assert.IsAssignableFrom<ObjectResult>(result.Result).StatusCode);
                    return;
                }

                Assert.Matches(@"\A[0-9]{4}-[0-9]{2}-[0-9]{2}\z", range.Start);
                Assert.Matches(@"\A[0-9]{4}-[0-9]{2}-[0-9]{2}\z", range.End);
                Assert.InRange(DateOnly.Parse(range.End, CultureInfo.InvariantCulture).DayNumber - DateOnly.Parse(range.Start, CultureInfo.InvariantCulture).DayNumber, 0, CalendarService.MaxRangeDays - 1);
            });
    }

    /// <summary>Whatever a path or value holds, a key only ever goes to its own service's API.</summary>
    [Fact]
    public Task Requests_never_leave_the_api_root()
    {
        string[] servers = ["http://sonarr:8989", "https://sonarr.test/base/", "http://10.0.0.2:8989/api/v3"];
        return new FuzzCampaign(output).Run(
            "api-url",
            (random, iteration) => (Path: FuzzInputs.Text(random, iteration, "calendar", "mediacover/2/poster-250.jpg", "queue/details"), Value: FuzzInputs.Text(random, iteration)),
            input =>
            {
                foreach (var server in servers)
                {
                    var connection = ArrConnection.Create(ArrKind.Sonarr, server, "0123456789abcdef0123456789abcdef");
                    Uri url;
                    try
                    {
                        url = connection.Build(input.Path, [new("start", input.Value)]);
                    }
                    catch (Exception error) when (error is ArrConfigurationException or UriFormatException)
                    {
                        continue;
                    }

                    Assert.Equal(connection.ApiRoot.GetLeftPart(UriPartial.Authority), url.GetLeftPart(UriPartial.Authority));
                    Assert.StartsWith(connection.ApiRoot.AbsolutePath, url.AbsolutePath, StringComparison.Ordinal);
                    Assert.DoesNotContain("..", url.AbsolutePath.Split('/'));
                    Assert.StartsWith("?start=", url.Query, StringComparison.Ordinal);
                    Assert.DoesNotContain('&', url.Query);
                }
            });
    }

    /// <summary>A sanitized value cannot start a new log entry or hide part of one, whatever it holds.</summary>
    [Fact]
    public Task Log_values_cannot_forge_or_disguise_an_entry()
        => new FuzzCampaign(output).Run("log-sanitizer", (random, iteration) => FuzzInputs.Text(random, iteration), value =>
        {
            var logged = LogSanitizer.ForLog(value);

            Assert.NotEmpty(logged);
            Assert.True(logged.Length <= 256 + 3, $"{logged.Length} characters were logged");
            foreach (var rune in logged.EnumerateRunes())
            {
                var category = Rune.GetUnicodeCategory(rune);
                Assert.False(
                    category is UnicodeCategory.Control or UnicodeCategory.Format or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator,
                    $"U+{rune.Value:X4} ({category}) survived sanitizing");
            }
        });
}
