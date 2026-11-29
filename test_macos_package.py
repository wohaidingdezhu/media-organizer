"""Exercise the existing Mac build tool on both OSes without mounting any image."""
import contextlib
import importlib.util
import io
from pathlib import Path
import subprocess
import unittest
from unittest import mock


spec = importlib.util.spec_from_file_location('media_macos_package', Path(__file__).parent / 'packaging' / 'macos_package.py')
package = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package)


class MacImageBuildTests(unittest.TestCase):
    command = ['hdiutil', 'create', '/generated/Media Organizer.dmg']

    def error(self, message, output=''):
        return subprocess.CalledProcessError(1, self.command, output=output, stderr=message)

    def run_image(self, outcomes):
        return mock.patch.object(package.subprocess, 'run', side_effect=outcomes)

    def test_busy_resources_retry_same_command_and_preserve_diagnostics(self):
        busy = self.error('hdiutil: create failed - Resource busy\n')
        output, errors = io.StringIO(), io.StringIO()
        with self.run_image([busy, busy, subprocess.CompletedProcess(self.command, 0, 'created\n', '')]) as run, \
                mock.patch.object(package.time, 'sleep') as sleep, contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            package.create_image(self.command)
        self.assertEqual(run.call_count, 3)
        for call in run.call_args_list:
            self.assertEqual(call, mock.call(self.command, check=True, capture_output=True, text=True, encoding='utf-8'))
        self.assertEqual(sleep.call_args_list, [mock.call(2), mock.call(4)])
        self.assertIn('retry 3/3', output.getvalue())
        self.assertIn('created', output.getvalue())
        self.assertEqual(errors.getvalue().count('Resource busy'), 2)

    def test_persistent_busy_resources_still_fail_after_three_attempts(self):
        busy = self.error('hdiutil: create failed - Resource busy\n')
        with self.run_image([busy] * 3) as run, mock.patch.object(package.time, 'sleep') as sleep, \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(subprocess.CalledProcessError) as caught:
                package.create_image(self.command)
        self.assertIs(caught.exception, busy)
        self.assertEqual(run.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    def test_other_errors_and_resource_text_in_paths_are_not_retried(self):
        for stderr, stdout in (('hdiutil: create failed - Permission denied\n', ''),
                               ('invalid file /generated/Resource busy.dmg\n', ''),
                               ('', 'hdiutil: create failed - Resource busy')):
            with self.subTest(stderr=stderr, stdout=stdout):
                with self.run_image([self.error(stderr, stdout)]) as run, mock.patch.object(package.time, 'sleep') as sleep, \
                        contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    with self.assertRaises(subprocess.CalledProcessError):
                        package.create_image(self.command)
                self.assertEqual(run.call_count, 1)
                sleep.assert_not_called()

    def test_success_does_not_retry_or_hide_output(self):
        output = io.StringIO()
        with self.run_image([subprocess.CompletedProcess(self.command, 0, 'created\n', '')]) as run, \
                mock.patch.object(package.time, 'sleep') as sleep, contextlib.redirect_stdout(output):
            package.create_image(self.command)
        self.assertEqual(run.call_count, 1)
        sleep.assert_not_called()
        self.assertEqual(output.getvalue(), 'created\n')
